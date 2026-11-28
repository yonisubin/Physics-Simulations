//! Material parameters and their temperature dependence.
//!
//! Silicon only in v1, but everything goes through [`Material`] so another
//! semiconductor is a new constructor, not a code change.

use crate::constants::{EPS0, K_B_EV, T300};
use serde::{Deserialize, Serialize};

/// Bulk semiconductor + gate insulator parameters at a given temperature.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Material {
    pub name: String,
    /// Temperature [K].
    pub temperature: f64,
    /// Band gap at `temperature` [eV].
    pub eg: f64,
    /// Electron affinity [eV].
    pub chi: f64,
    /// Intrinsic carrier density at `temperature` [cm^-3].
    pub ni: f64,
    /// Relative permittivity of the semiconductor.
    pub eps_r: f64,
    /// Relative permittivity of the gate oxide.
    pub eps_ox_r: f64,
    /// Electron / hole low-field, low-doping mobility [cm^2/Vs] (temperature scaled).
    pub mu_n_max: f64,
    pub mu_p_max: f64,
    /// Constant-mobility model values [cm^2/Vs] (temperature scaled).
    pub mu_n_const: f64,
    pub mu_p_const: f64,
    /// Caughey–Thomas doping-dependence parameters.
    pub ct_n: CaugheyThomas,
    pub ct_p: CaugheyThomas,
    /// Saturation velocities [cm/s] and field-dependence exponents.
    pub vsat_n: f64,
    pub vsat_p: f64,
    pub beta_n: f64,
    pub beta_p: f64,
    /// Auger coefficients [cm^6/s].
    pub auger_n: f64,
    pub auger_p: f64,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct CaugheyThomas {
    pub mu_min: f64,
    pub mu_max: f64,
    pub n_ref: f64,
    pub alpha: f64,
}

impl CaugheyThomas {
    pub fn mobility(&self, n_total: f64) -> f64 {
        self.mu_min + (self.mu_max - self.mu_min) / (1.0 + (n_total / self.n_ref).powf(self.alpha))
    }
}

/// Silicon band gap with Varshni temperature dependence, pinned to 1.12 eV at 300 K.
pub fn silicon_band_gap(t: f64) -> f64 {
    let varshni = |t: f64| 1.17 - 4.73e-4 * t * t / (t + 636.0);
    1.12 + varshni(t) - varshni(T300)
}

impl Material {
    /// Silicon. `n_i(300 K) = 1.0e10 cm^-3` (documented choice, see README).
    ///
    /// Temperature scaling: `n_i ∝ T^1.5 exp(-Eg(T)/2kT)`, lattice mobility ∝ `T^-2.5`
    /// (electrons) and `T^-2.2` (holes), `v_sat` held constant.
    pub fn silicon(temperature: f64) -> Self {
        let t = temperature;
        let eg = silicon_band_gap(t);
        let eg300 = silicon_band_gap(T300);
        let ni = 1.0e10
            * (t / T300).powf(1.5)
            * (-eg / (2.0 * K_B_EV * t) + eg300 / (2.0 * K_B_EV * T300)).exp();
        let sn = (t / T300).powf(-2.5);
        let sp = (t / T300).powf(-2.2);
        Material {
            name: "Si".into(),
            temperature: t,
            eg,
            chi: 4.05,
            ni,
            eps_r: 11.7,
            eps_ox_r: 3.9,
            mu_n_max: 1414.0 * sn,
            mu_p_max: 470.5 * sp,
            mu_n_const: 1350.0 * sn,
            mu_p_const: 480.0 * sp,
            ct_n: CaugheyThomas {
                mu_min: 68.5,
                mu_max: 1414.0 * sn,
                n_ref: 9.2e16,
                alpha: 0.711,
            },
            ct_p: CaugheyThomas {
                mu_min: 44.9,
                mu_max: 470.5 * sp,
                n_ref: 2.23e17,
                alpha: 0.719,
            },
            vsat_n: 1.0e7,
            vsat_p: 8.37e6,
            beta_n: 2.0,
            beta_p: 1.0,
            auger_n: 2.8e-31,
            auger_p: 9.9e-32,
        }
    }

    /// Thermal voltage kT/q [V].
    pub fn vt(&self) -> f64 {
        K_B_EV * self.temperature
    }

    /// Semiconductor permittivity [F/cm].
    pub fn eps(&self) -> f64 {
        self.eps_r * EPS0
    }

    /// Oxide permittivity [F/cm].
    pub fn eps_ox(&self) -> f64 {
        self.eps_ox_r * EPS0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silicon_300k_values() {
        let si = Material::silicon(300.0);
        assert!((si.ni - 1.0e10).abs() < 1.0);
        assert!((si.eg - 1.12).abs() < 1e-12);
        assert!((si.vt() - 0.025852).abs() < 1e-5);
    }

    #[test]
    fn ni_increases_with_temperature() {
        let a = Material::silicon(300.0).ni;
        let b = Material::silicon(350.0).ni;
        // Roughly 30x per 50 K near room temperature.
        assert!(b / a > 10.0 && b / a < 100.0, "ratio {}", b / a);
    }

    #[test]
    fn caughey_thomas_limits() {
        let si = Material::silicon(300.0);
        assert!((si.ct_n.mobility(1e10) - 1414.0).abs() < 1.0);
        assert!((si.ct_n.mobility(1e22) - 68.5).abs() < 1.0);
        // Textbook value near 1e17: ~ 750-800 cm^2/Vs.
        let m = si.ct_n.mobility(1e17);
        assert!(m > 650.0 && m < 850.0, "mu_n(1e17) = {m}");
    }
}
