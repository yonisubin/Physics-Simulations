//! Nonlinear solvers (FR-9): damped Newton, Gummel iteration and bias
//! continuation.

pub mod continuation;
pub mod damping;
pub mod gummel;
pub mod newton;

use crate::linalg::LinearSolverKind;
use serde::{Deserialize, Serialize};

pub use damping::Damping;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Method {
    /// Fully coupled Newton, falling back to Gummel-then-Newton on failure.
    #[default]
    Auto,
    Newton,
    Gummel,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct SolverOptions {
    pub method: Method,
    /// Convergence tolerance on the max-abs update, in units of kT/q.
    pub tolerance: f64,
    pub max_iterations: u32,
    pub damping: Damping,
    /// Largest bias step attempted by continuation [V].
    pub max_bias_step: f64,
    /// Smallest bias step before giving up [V].
    pub min_bias_step: f64,
    pub linear_solver: LinearSolverKind,
}

impl Default for SolverOptions {
    fn default() -> Self {
        SolverOptions {
            method: Method::Auto,
            tolerance: 1e-9,
            max_iterations: 60,
            damping: Damping::Logarithmic,
            max_bias_step: 0.25,
            min_bias_step: 1e-4,
            linear_solver: LinearSolverKind::Auto,
        }
    }
}

/// Convergence report for one nonlinear solve (FR-12).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Convergence {
    pub converged: bool,
    pub iterations: u32,
    /// Max-abs update of the last iteration (kT/q units).
    pub update_norm: f64,
    /// Scaled residual norms: [Poisson, electron, hole].
    pub residuals: [f64; 3],
    /// Update norm per iteration (for the residual-history plot).
    pub history: Vec<f64>,
    /// Number of continuation sub-steps used to reach this bias.
    pub bias_steps: u32,
    pub method: String,
    pub message: String,
}
