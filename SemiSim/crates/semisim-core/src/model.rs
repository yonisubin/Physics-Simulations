//! Physical model selection and the per-mesh precomputed model data.

use crate::material::Material;
use crate::mesh::FvMesh;
use crate::mobility::{self, MobilityModel};
use crate::recomb::{Auger, Srh};
use crate::scaling::Scaling;
use crate::stats::{Boltzmann, CarrierStatistics};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct ModelSpec {
    pub mobility: MobilityModel,
    pub velocity_saturation: bool,
    pub srh: bool,
    pub auger: bool,
}

impl Default for ModelSpec {
    fn default() -> Self {
        ModelSpec {
            mobility: MobilityModel::Constant,
            velocity_saturation: false,
            srh: true,
            auger: false,
        }
    }
}

/// SRH lifetimes [s] and trap level relative to the intrinsic level [eV].
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Lifetimes {
    pub tau_n: f64,
    pub tau_p: f64,
    #[serde(default)]
    pub trap_level_ev: f64,
}

impl Default for Lifetimes {
    fn default() -> Self {
        Lifetimes {
            tau_n: 1e-7,
            tau_p: 1e-7,
            trap_level_ev: 0.0,
        }
    }
}

/// Model data ready for assembly (all normalized).
pub struct Physics {
    pub mat: Material,
    pub s: Scaling,
    pub stats: Box<dyn CarrierStatistics>,
    /// True when `stats` is Maxwell–Boltzmann (enables the quasi-Fermi SG form).
    pub boltzmann: bool,
    /// Normalized net doping per node.
    pub c: Vec<f64>,
    /// Normalized low-field mobility per node and per edge.
    pub mu_n_node: Vec<f64>,
    pub mu_p_node: Vec<f64>,
    pub mu_n_edge: Vec<f64>,
    pub mu_p_edge: Vec<f64>,
    /// Velocity saturation: `k` factors (see [`mobility::field_dependent`]) and exponents.
    pub vsat: Option<[(f64, f64); 2]>,
    /// Smoothing field for |F| in the velocity-saturation model (normalized).
    pub vsat_f0: f64,
    pub srh: Option<Srh>,
    pub auger: Option<Auger>,
}

impl Physics {
    pub fn new(
        mesh: &FvMesh,
        mat: &Material,
        s: &Scaling,
        models: &ModelSpec,
        life: &Lifetimes,
    ) -> Self {
        let n = mesh.n_nodes();
        let c = mesh.net_doping(s);
        let mut mu_n_node = vec![0.0; n];
        let mut mu_p_node = vec![0.0; n];
        for k in 0..n {
            let (mn, mp) = mobility::low_field(models.mobility, mat, mesh.nd[k], mesh.na[k]);
            mu_n_node[k] = mn / s.mu0;
            mu_p_node[k] = mp / s.mu0;
        }
        let mu_n_edge = mesh
            .edges
            .iter()
            .map(|e| 0.5 * (mu_n_node[e.a] + mu_n_node[e.b]))
            .collect();
        let mu_p_edge = mesh
            .edges
            .iter()
            .map(|e| 0.5 * (mu_p_node[e.a] + mu_p_node[e.b]))
            .collect();
        let vsat = models.velocity_saturation.then(|| {
            // a = mu * F_phys / vsat, F_phys = F * V0 / x0, mu in cm^2/Vs = mu_norm * mu0
            let kf = |vs: f64| s.mu0 * s.v0 / (s.x0 * vs);
            [(kf(mat.vsat_n), mat.beta_n), (kf(mat.vsat_p), mat.beta_p)]
        });
        let srh = models.srh.then(|| {
            let et = life.trap_level_ev / s.v0;
            Srh {
                tau_n: life.tau_n / s.t0,
                tau_p: life.tau_p / s.t0,
                n1: et.exp(),
                p1: (-et).exp(),
            }
        });
        let auger = models.auger.then(|| {
            let f = s.c0 * s.c0 * s.c0 / s.r0;
            Auger {
                cn: mat.auger_n * f,
                cp: mat.auger_p * f,
            }
        });
        Physics {
            mat: mat.clone(),
            s: *s,
            stats: Box::new(Boltzmann),
            boltzmann: true,
            c,
            mu_n_node,
            mu_p_node,
            mu_n_edge,
            mu_p_edge,
            vsat,
            vsat_f0: 100.0 * s.x0 / s.v0,
            srh,
            auger,
        }
    }
}
