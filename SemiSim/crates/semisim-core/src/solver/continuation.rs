//! Boundary conditions, equilibrium initial guess and bias continuation.

use super::{gummel, newton, Convergence, Method, SolverOptions};
use crate::discretize::{Bc, Block, State, NV};
use crate::linalg::LinearSolver;
use crate::mesh::{ContactKind, FvMesh};
use crate::model::Physics;
use std::collections::BTreeMap;

pub type Biases = BTreeMap<String, f64>;

/// Linear solvers kept alive across solves (pattern caches).
pub struct Solvers {
    pub coupled: LinearSolver,
    pub poisson: LinearSolver,
    pub scalar: LinearSolver,
}

impl Solvers {
    pub fn new(mesh: &FvMesh, opts: &SolverOptions) -> Self {
        let one_d = mesh.dim == 1;
        Solvers {
            coupled: LinearSolver::new(opts.linear_solver, if one_d { NV } else { 0 }),
            poisson: LinearSolver::new(opts.linear_solver, if one_d { NV } else { 0 }),
            scalar: LinearSolver::new(opts.linear_solver, if one_d { 1 } else { 0 }),
        }
    }
}

fn bias(b: &Biases, name: &str) -> f64 {
    b.get(name).copied().unwrap_or(0.0)
}

/// Dirichlet values for the given contact biases [V].
pub fn boundary_conditions(mesh: &FvMesh, ph: &Physics, biases: &Biases) -> Bc {
    let mut fixed = vec![None; mesh.n_nodes() * NV];
    let v0 = ph.s.v0;
    for c in &mesh.contacts {
        let v = bias(biases, &c.name) / v0;
        for &k in &c.nodes {
            match c.kind {
                ContactKind::Ohmic => {
                    fixed[k * NV] = Some(v + ph.stats.neutral_potential(ph.c[k]));
                    fixed[k * NV + 1] = Some(v);
                    fixed[k * NV + 2] = Some(v);
                }
                ContactKind::Gate { offset_v } => {
                    fixed[k * NV] = Some(v - offset_v / v0);
                }
            }
        }
    }
    Bc { fixed }
}

/// Charge-neutral initial guess (oxide nodes take the gate potential).
pub fn initial_state(mesh: &FvMesh, ph: &Physics, biases: &Biases) -> State {
    let n = mesh.n_nodes();
    let bc = boundary_conditions(mesh, ph, biases);
    let gate_psi = (0..n)
        .find_map(|k| {
            if !mesh.semi[k] {
                bc.fixed[k * NV]
            } else {
                None
            }
        })
        .unwrap_or(0.0);
    let mut st = State::zeros(n);
    for k in 0..n {
        st.psi[k] = if mesh.semi[k] {
            ph.stats.neutral_potential(ph.c[k])
        } else {
            gate_psi
        };
        for v in 0..NV {
            if let Some(x) = bc.fixed[k * NV + v] {
                match v {
                    0 => st.psi[k] = x,
                    1 => st.set_phin(k, x),
                    _ => st.set_phip(k, x),
                }
            }
        }
    }
    st
}

/// One nonlinear solve at fixed boundary conditions with the configured method.
pub fn solve_point(
    mesh: &FvMesh,
    ph: &Physics,
    st: &mut State,
    bc: &Bc,
    opts: &SolverOptions,
    sv: &mut Solvers,
) -> Convergence {
    match opts.method {
        Method::Newton => newton::solve(mesh, ph, st, bc, Block::Coupled, opts, &mut sv.coupled),
        Method::Gummel => gummel::solve(
            mesh,
            ph,
            st,
            bc,
            opts,
            &mut sv.poisson,
            &mut sv.scalar,
            opts.max_iterations.max(200),
        ),
        Method::Auto => {
            let c = newton::solve(mesh, ph, st, bc, Block::Coupled, opts, &mut sv.coupled);
            if c.converged {
                return c;
            }
            let backup = st.clone();
            let g = gummel::solve(mesh, ph, st, bc, opts, &mut sv.poisson, &mut sv.scalar, 60);
            let mut c2 = newton::solve(mesh, ph, st, bc, Block::Coupled, opts, &mut sv.coupled);
            if c2.converged {
                c2.method = "gummel+newton".into();
                c2.iterations += g.iterations;
                let mut h = g.history.clone();
                h.extend(c2.history);
                c2.history = h;
            } else {
                *st = backup;
            }
            c2
        }
    }
}

/// Equilibrium solve (all contacts at 0 V): nonlinear Poisson with φ = 0.
pub fn equilibrium(
    mesh: &FvMesh,
    ph: &Physics,
    opts: &SolverOptions,
    sv: &mut Solvers,
) -> (State, Convergence) {
    let b = Biases::new();
    let mut st = initial_state(mesh, ph, &b);
    let bc = boundary_conditions(mesh, ph, &b);
    let mut popts = opts.clone();
    popts.max_iterations = popts.max_iterations.max(200);
    // With φ_n = φ_p = 0 the continuity equations hold exactly (every SG flux
    // vanishes and R = 0), so the nonlinear Poisson solve *is* the full solve.
    let mut c = newton::solve(
        mesh,
        ph,
        &mut st,
        &bc,
        Block::Poisson,
        &popts,
        &mut sv.poisson,
    );
    if c.converged {
        c.residuals = crate::discretize::residual_norms(mesh, ph, &st, &bc);
    }
    (st, c)
}

/// Ramp the contact biases from `from` to `to`, splitting the step on failure
/// (FR-9). On failure the state holds the last converged sub-step and the
/// returned biases tell how far we got.
pub fn ramp(
    mesh: &FvMesh,
    ph: &Physics,
    st: &mut State,
    from: &Biases,
    to: &Biases,
    opts: &SolverOptions,
    sv: &mut Solvers,
) -> (Convergence, Biases) {
    let names: Vec<String> = from
        .keys()
        .chain(to.keys())
        .cloned()
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    let at = |t: f64| -> Biases {
        names
            .iter()
            .map(|n| (n.clone(), bias(from, n) + t * (bias(to, n) - bias(from, n))))
            .collect()
    };
    let span = names
        .iter()
        .map(|n| (bias(to, n) - bias(from, n)).abs())
        .fold(0.0, f64::max);
    let mut done = 0.0f64;
    if span == 0.0 {
        let bc = boundary_conditions(mesh, ph, to);
        let mut c = solve_point(mesh, ph, st, &bc, opts, sv);
        c.bias_steps = 1;
        return (c, to.clone());
    }
    let mut step = (opts.max_bias_step / span).min(1.0);
    let mut steps = 0u32;
    let mut total_iters = 0u32;
    let mut history = Vec::new();
    loop {
        let t = (done + step).min(1.0);
        let bc = boundary_conditions(mesh, ph, &at(t));
        let prev = st.clone();
        let mut c = solve_point(mesh, ph, st, &bc, opts, sv);
        if !c.converged {
            *st = prev;
        }
        total_iters += c.iterations;
        if c.converged {
            done = t;
            steps += 1;
            history.extend(c.history.iter().copied());
            if done >= 1.0 {
                c.iterations = total_iters;
                c.bias_steps = steps;
                c.history = history;
                return (c, to.clone());
            }
            // Grow the step after easy solves (Newton + 2 polish iterations ≈ 6–9).
            let grow = if c.iterations <= 9 {
                2.0
            } else if c.iterations <= 15 {
                1.25
            } else {
                1.0
            };
            step = (step * grow).min(opts.max_bias_step * 4.0 / span);
        } else {
            step *= 0.5;
            if step * span < opts.min_bias_step {
                c.iterations = total_iters;
                c.bias_steps = steps;
                c.message = format!(
                    "bias continuation failed at {:.4} of the step: {}",
                    done, c.message
                );
                return (c, at(done));
            }
        }
    }
}
