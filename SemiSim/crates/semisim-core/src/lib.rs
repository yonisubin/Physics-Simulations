//! # semisim-core
//!
//! Steady-state drift-diffusion device simulator: nonlinear Poisson coupled to
//! electron and hole continuity, discretized with the box method and
//! Scharfetter–Gummel fluxes, solved by damped Newton / Gummel iteration with
//! bias continuation. No UI dependencies — the web app (WASM) and the Python
//! validation harness are thin wrappers over [`api::Simulation`].

// Numerical kernels index several parallel arrays by node/edge number; the
// iterator rewrites clippy suggests obscure that, so these two lints are off.
#![allow(clippy::needless_range_loop, clippy::too_many_arguments)]

pub mod api;
pub mod constants;
pub mod device;
pub mod discretize;
pub mod linalg;
pub mod material;
pub mod mesh;
pub mod mobility;
pub mod model;
pub mod postprocess;
pub mod recomb;
pub mod scaling;
pub mod solver;
pub mod stats;

pub use api::{BiasPointResult, Simulation, SimulationRequest, SweepSpec};
