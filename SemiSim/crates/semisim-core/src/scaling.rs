//! Normalization (FR-7).
//!
//! Every equation is solved in dimensionless form:
//!
//! | quantity       | scale                                       |
//! |----------------|---------------------------------------------|
//! | potential      | `V0 = kT/q`                                  |
//! | concentration  | `C0 = n_i`                                   |
//! | length         | `x0 = L_D = sqrt(eps_s V_T / (q n_i))`       |
//! | mobility       | `mu0 = 1 cm^2/Vs`, so `D0 = mu0 V0`          |
//! | current dens.  | `J0 = q D0 C0 / x0`                          |
//! | recombination  | `R0 = D0 C0 / x0^2`                          |
//! | time           | `t0 = x0^2 / D0`                             |
//!
//! With these choices Poisson's equation becomes
//! `div((eps_r/eps_si) grad psi) = -(p - n + C)` with no prefactor.

use crate::constants::Q;
use crate::material::Material;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Scaling {
    pub v0: f64,
    pub c0: f64,
    pub x0: f64,
    pub mu0: f64,
    pub d0: f64,
    pub j0: f64,
    pub r0: f64,
    pub t0: f64,
    /// Semiconductor permittivity [F/cm], the permittivity reference.
    pub eps_s: f64,
}

impl Scaling {
    pub fn new(mat: &Material) -> Self {
        let v0 = mat.vt();
        let c0 = mat.ni;
        let eps_s = mat.eps();
        let x0 = (eps_s * v0 / (Q * c0)).sqrt();
        let mu0 = 1.0;
        let d0 = mu0 * v0;
        Scaling {
            v0,
            c0,
            x0,
            mu0,
            d0,
            j0: Q * d0 * c0 / x0,
            r0: d0 * c0 / (x0 * x0),
            t0: x0 * x0 / d0,
            eps_s,
        }
    }

    /// Length in micrometres → normalized.
    pub fn len_um(&self, um: f64) -> f64 {
        um * 1e-4 / self.x0
    }

    /// Normalized length → micrometres.
    pub fn to_um(&self, x: f64) -> f64 {
        x * self.x0 * 1e4
    }

    /// Normalized sheet charge (per unit normalized area) from a density in cm^-2.
    pub fn sheet(&self, per_cm2: f64) -> f64 {
        per_cm2 / (self.c0 * self.x0)
    }

    /// Normalized electric field → V/cm.
    pub fn field(&self, e: f64) -> f64 {
        e * self.v0 / self.x0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn intrinsic_debye_length_si_300k() {
        let s = Scaling::new(&Material::silicon(300.0));
        // L_D = sqrt(eps V_T / (q n_i)) ~ 40.9 um for n_i = 1e10.
        let ld_um = s.x0 * 1e4;
        assert!((ld_um - 40.9).abs() < 0.2, "L_D = {ld_um} um");
        assert!((s.to_um(s.len_um(1.234)) - 1.234).abs() < 1e-12);
    }
}
