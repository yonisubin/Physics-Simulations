//! Serializable request / result types and the streaming simulation driver.

use crate::device::{Device, DeviceInfo, DeviceSpec, MeshSpec};
use crate::discretize::State;
use crate::material::Material;
use crate::model::{ModelSpec, Physics};
use crate::postprocess::{self, Fields};
use crate::scaling::Scaling;
use crate::solver::continuation::{self, Biases, Solvers};
use crate::solver::{Convergence, SolverOptions};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

fn default_temperature() -> f64 {
    300.0
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SimulationRequest {
    pub device: DeviceSpec,
    #[serde(default)]
    pub mesh: MeshSpec,
    #[serde(default)]
    pub models: ModelSpec,
    #[serde(default = "default_temperature")]
    pub temperature_k: f64,
    pub sweep: SweepSpec,
    #[serde(default)]
    pub solver: SolverOptions,
    /// Include node fields in every result (disable for fast I–V-only sweeps).
    #[serde(default = "yes")]
    pub include_fields: bool,
}

fn yes() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SweepSpec {
    /// One bias configuration (FR-16).
    OperatingPoint {
        #[serde(default)]
        biases: Biases,
    },
    /// Sweep one contact linearly (FR-17).
    Sweep {
        contact: String,
        start: f64,
        stop: f64,
        steps: u32,
        #[serde(default)]
        fixed: Biases,
    },
    /// Nested sweep: one curve per outer value (FR-18).
    Family {
        outer_contact: String,
        outer_values: Vec<f64>,
        contact: String,
        start: f64,
        stop: f64,
        steps: u32,
        #[serde(default)]
        fixed: Biases,
    },
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Residuals {
    pub poisson: f64,
    pub electron: f64,
    pub hole: f64,
    pub update_norm: f64,
    pub history: Vec<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BiasPointResult {
    pub index: u32,
    /// Curve index for families (0 otherwise).
    pub curve: u32,
    pub biases: Biases,
    pub converged: bool,
    pub iterations: u32,
    pub bias_steps: u32,
    pub method: String,
    pub message: String,
    pub residuals: Residuals,
    pub terminal_currents: BTreeMap<String, f64>,
    pub scalars: BTreeMap<String, f64>,
    pub fields: Option<Fields>,
}

/// A prepared simulation that yields one [`BiasPointResult`] per sweep step.
pub struct Simulation {
    pub device: Device,
    pub physics: Physics,
    pub opts: SolverOptions,
    include_fields: bool,
    state: State,
    biases: Biases,
    plan: Vec<(u32, Biases)>,
    curve_start: Option<(u32, State, Biases)>,
    next: usize,
    pub equilibrium: Convergence,
}

impl Simulation {
    pub fn new(req: &SimulationRequest) -> Result<Self, String> {
        if !(req.temperature_k > 50.0 && req.temperature_k < 700.0) {
            return Err("temperature must be between 50 K and 700 K".into());
        }
        let mat = Material::silicon(req.temperature_k);
        let s = Scaling::new(&mat);
        let device = Device::build(&req.device, &mat, &s, &req.mesh)?;
        let physics = Physics::new(&device.mesh, &mat, &s, &req.models, &device.lifetimes);
        let mut sv = Solvers::new(&device.mesh, &req.solver);
        let (state, eq) = continuation::equilibrium(&device.mesh, &physics, &req.solver, &mut sv);
        if !eq.converged {
            return Err(format!("equilibrium solve failed: {}", eq.message));
        }
        let plan = build_plan(&req.sweep);
        for (_, b) in &plan {
            for name in b.keys() {
                if device.mesh.contact(name).is_none() {
                    return Err(format!("unknown contact '{name}'"));
                }
            }
        }
        Ok(Simulation {
            device,
            physics,
            opts: req.solver.clone(),
            include_fields: req.include_fields,
            state,
            biases: Biases::new(),
            plan,
            curve_start: None,
            next: 0,
            equilibrium: eq,
        })
    }

    pub fn info(&self) -> &DeviceInfo {
        &self.device.info
    }

    pub fn total_points(&self) -> usize {
        self.plan.len()
    }

    /// Solve the next bias point of the sweep.
    pub fn next_point(&mut self) -> Option<BiasPointResult> {
        if self.next >= self.plan.len() {
            return None;
        }
        let (curve, target) = self.plan[self.next].clone();
        // Families: restart each curve from the previous curve's first point.
        if let Some((c, st, b)) = &self.curve_start {
            if *c != curve {
                self.state = st.clone();
                self.biases = b.clone();
            }
        }
        let mesh = &self.device.mesh;
        let mut sv = Solvers::new(mesh, &self.opts);
        let (conv, reached) = continuation::ramp(
            mesh,
            &self.physics,
            &mut self.state,
            &self.biases,
            &target,
            &self.opts,
            &mut sv,
        );
        self.biases = reached;
        let first_of_curve = self
            .curve_start
            .as_ref()
            .map(|(c, _, _)| *c != curve)
            .unwrap_or(true);
        if first_of_curve && conv.converged {
            self.curve_start = Some((curve, self.state.clone(), self.biases.clone()));
        }
        let res = self.result(self.next as u32, curve, &target, conv);
        self.next += 1;
        Some(res)
    }

    fn result(
        &self,
        index: u32,
        curve: u32,
        target: &Biases,
        conv: Convergence,
    ) -> BiasPointResult {
        let mesh = &self.device.mesh;
        let ph = &self.physics;
        let f = postprocess::fields(mesh, ph, &self.state);
        let scalars = postprocess::scalars(mesh, ph, &self.state, &f, &self.device.info.kind);
        let mut biases = target.clone();
        for c in &mesh.contacts {
            biases.entry(c.name.clone()).or_insert(0.0);
        }
        BiasPointResult {
            index,
            curve,
            biases,
            converged: conv.converged,
            iterations: conv.iterations,
            bias_steps: conv.bias_steps,
            method: conv.method,
            message: conv.message,
            residuals: Residuals {
                poisson: conv.residuals[0],
                electron: conv.residuals[1],
                hole: conv.residuals[2],
                update_norm: conv.update_norm,
                history: conv.history,
            },
            terminal_currents: postprocess::terminal_currents(
                mesh,
                ph,
                &self.state,
                self.device.current_scale,
            ),
            scalars,
            fields: self.include_fields.then_some(f),
        }
    }

    /// Run everything (convenience for tests and Python).
    pub fn run(req: &SimulationRequest) -> Result<(DeviceInfo, Vec<BiasPointResult>), String> {
        let mut sim = Simulation::new(req)?;
        let mut out = Vec::new();
        while let Some(r) = sim.next_point() {
            out.push(r);
        }
        Ok((sim.device.info.clone(), out))
    }
}

fn linspace(a: f64, b: f64, n: u32) -> Vec<f64> {
    if n <= 1 {
        return vec![a];
    }
    (0..n)
        .map(|i| a + (b - a) * i as f64 / (n - 1) as f64)
        .collect()
}

fn build_plan(s: &SweepSpec) -> Vec<(u32, Biases)> {
    match s {
        SweepSpec::OperatingPoint { biases } => vec![(0, biases.clone())],
        SweepSpec::Sweep {
            contact,
            start,
            stop,
            steps,
            fixed,
        } => linspace(*start, *stop, *steps)
            .into_iter()
            .map(|v| {
                let mut b = fixed.clone();
                b.insert(contact.clone(), v);
                (0, b)
            })
            .collect(),
        SweepSpec::Family {
            outer_contact,
            outer_values,
            contact,
            start,
            stop,
            steps,
            fixed,
        } => {
            let mut out = Vec::new();
            for (ci, ov) in outer_values.iter().enumerate() {
                for v in linspace(*start, *stop, *steps) {
                    let mut b = fixed.clone();
                    b.insert(outer_contact.clone(), *ov);
                    b.insert(contact.clone(), v);
                    out.push((ci as u32, b));
                }
            }
            out
        }
    }
}
