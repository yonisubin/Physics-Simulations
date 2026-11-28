//! Doping profile helpers.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum JunctionProfile {
    /// Step from N_A to N_D at the junction.
    #[default]
    Abrupt,
    /// Net doping varies linearly from −N_A to +N_D over `width_um`, centred on the junction.
    Linear { width_um: f64 },
}

/// Net doping (N_D − N_A, cm^-3) of a p-n junction at `x` (p side for x < xj).
/// Returns (N_D, N_A).
pub fn pn_junction(profile: JunctionProfile, x: f64, xj: f64, na: f64, nd: f64) -> (f64, f64) {
    match profile {
        JunctionProfile::Abrupt => {
            if x < xj {
                (0.0, na)
            } else {
                (nd, 0.0)
            }
        }
        JunctionProfile::Linear { width_um } => {
            let w = width_um.max(1e-6);
            let t = ((x - xj) / w + 0.5).clamp(0.0, 1.0);
            let net = -na + t * (na + nd);
            if net >= 0.0 {
                (net, 0.0)
            } else {
                (0.0, -net)
            }
        }
    }
}

/// Gaussian implant: `peak * exp(-(d/sigma)^2)` for distance `d ≥ 0`, `peak` inside.
pub fn gaussian(d: f64, sigma: f64, peak: f64) -> f64 {
    if d <= 0.0 {
        peak
    } else {
        peak * (-(d / sigma).powi(2)).exp()
    }
}
