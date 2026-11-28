//! Mobility models (FR-4).

use crate::material::Material;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum MobilityModel {
    /// Constant mobility (`mu_n_const`, `mu_p_const`).
    #[default]
    Constant,
    /// Caughey–Thomas doping dependence on total ionized impurity density.
    DopingDependent,
}

/// Low-field mobility [cm^2/Vs] at a node with donor/acceptor densities `nd`, `na`.
pub fn low_field(model: MobilityModel, mat: &Material, nd: f64, na: f64) -> (f64, f64) {
    match model {
        MobilityModel::Constant => (mat.mu_n_const, mat.mu_p_const),
        MobilityModel::DopingDependent => {
            let nt = nd + na;
            (mat.ct_n.mobility(nt), mat.ct_p.mobility(nt))
        }
    }
}

/// Caughey–Thomas field dependence (velocity saturation):
/// `mu(F) = mu0 / (1 + (mu0 F / vsat)^beta)^(1/beta)`.
///
/// `k` converts the normalized driving force into `mu0 F / vsat` per unit
/// mobility, i.e. `a = mu0 * F * k`. Returns `(mu, dmu/dF)`.
#[inline]
pub fn field_dependent(mu0: f64, f: f64, k: f64, beta: f64) -> (f64, f64) {
    let a = mu0 * f.abs() * k;
    if a < 1e-300 {
        let d = if beta == 1.0 { -mu0 * mu0 * k } else { 0.0 };
        return (mu0, d);
    }
    let ab = a.powf(beta);
    let base = 1.0 + ab;
    let mu = mu0 * base.powf(-1.0 / beta);
    // dmu/da = -mu0 a^(beta-1) base^(-1/beta - 1)
    let dmu_da = -mu0 * ab / a * base.powf(-1.0 / beta - 1.0);
    (mu, dmu_da * mu0 * k)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn velocity_saturates() {
        let vsat = 1e7;
        let mu0 = 1400.0;
        for &beta in &[1.0, 2.0] {
            // k = 1/vsat when F is in V/cm
            let (mu, _) = field_dependent(mu0, 1e6, 1.0 / vsat, beta);
            let v = mu * 1e6;
            assert!((v - vsat).abs() / vsat < 0.02, "v = {v}");
            let (mu_lo, _) = field_dependent(mu0, 1.0, 1.0 / vsat, beta);
            assert!((mu_lo - mu0).abs() / mu0 < 1e-3);
        }
    }

    #[test]
    fn derivative_matches_fd() {
        for &beta in &[1.0, 2.0] {
            for &f in &[1e2, 5e3, 2e4, 1e5] {
                let k = 1e-7;
                let h = f * 1e-6;
                let fd = (field_dependent(1000.0, f + h, k, beta).0
                    - field_dependent(1000.0, f - h, k, beta).0)
                    / (2.0 * h);
                let d = field_dependent(1000.0, f, k, beta).1;
                assert!(
                    (fd - d).abs() < 1e-5 * d.abs().max(1e-12),
                    "beta {beta} f {f}: {fd} vs {d}"
                );
            }
        }
    }
}
