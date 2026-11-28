//! Carrier statistics (FR-2).
//!
//! Densities are expressed through the normalized "electrochemical" arguments
//! `eta_n = psi - phi_n` and `eta_p = phi_p - psi` (in units of kT/q), relative to
//! the intrinsic density. Boltzmann statistics with full ionization are the v1
//! model; Fermi–Dirac or incomplete ionization can be added by implementing
//! [`CarrierStatistics`].

pub trait CarrierStatistics: Send + Sync {
    /// Normalized electron density and its derivative w.r.t. `eta_n`.
    fn electron(&self, eta_n: f64) -> (f64, f64);
    /// Normalized hole density and its derivative w.r.t. `eta_p`.
    fn hole(&self, eta_p: f64) -> (f64, f64);
    /// Potential at which a region with normalized net doping `c` is neutral
    /// in equilibrium (`phi_n = phi_p = 0`).
    fn neutral_potential(&self, c: f64) -> f64;
    /// Inverse of [`CarrierStatistics::electron`]: `eta_n` for density `n`.
    fn electron_eta(&self, n: f64) -> f64;
    /// Inverse of [`CarrierStatistics::hole`]: `eta_p` for density `p`.
    fn hole_eta(&self, p: f64) -> f64;
}

/// Maxwell–Boltzmann statistics: `n = exp(eta_n)`, `p = exp(eta_p)`.
#[derive(Clone, Copy, Debug, Default)]
pub struct Boltzmann;

impl CarrierStatistics for Boltzmann {
    #[inline]
    fn electron(&self, eta_n: f64) -> (f64, f64) {
        let n = eta_n.exp();
        (n, n)
    }
    #[inline]
    fn hole(&self, eta_p: f64) -> (f64, f64) {
        let p = eta_p.exp();
        (p, p)
    }
    /// `n - p = c` with `n p = 1` gives `psi = asinh(c / 2)`.
    fn neutral_potential(&self, c: f64) -> f64 {
        (0.5 * c).asinh()
    }
    fn electron_eta(&self, n: f64) -> f64 {
        n.max(1e-300).ln()
    }
    fn hole_eta(&self, p: f64) -> f64 {
        p.max(1e-300).ln()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neutral_potential_is_charge_neutral() {
        let s = Boltzmann;
        for &c in &[-1e10, -1e6, -3.0, 0.0, 2.0, 1e5, 1e10] {
            let psi = s.neutral_potential(c);
            let n = s.electron(psi).0;
            let p = s.hole(-psi).0;
            let err = (n - p - c).abs() / (1.0 + c.abs());
            assert!(err < 1e-12, "c={c} err={err}");
        }
    }
}
