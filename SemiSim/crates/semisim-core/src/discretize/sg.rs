//! Scharfetter–Gummel edge fluxes (FR-8) and their Jacobian entries.
//!
//! For an edge a→b with `Δ = ψ_b − ψ_a` (normalized) and coupling `c = face·μ/len`:
//!
//! * electrons: `J_n = c [ n_b B(Δ) − n_a B(−Δ) ]`
//! * holes:     `J_p = c [ p_a B(Δ) − p_b B(−Δ) ]`
//!
//! Both are (normalized) currents flowing from a to b. They reduce to pure
//! diffusion for `Δ → 0` and to upwinded drift for `|Δ| ≫ 1`, and vanish exactly
//! for equilibrium (Boltzmann) profiles.
//!
//! With Boltzmann statistics the brackets are evaluated in the algebraically
//! identical, cancellation-free form
//! `J_n = −c B(Δ) n_b expm1(φ_n,b − φ_n,a)`, `J_p = −c B(Δ) p_a expm1(φ_p,b − φ_p,a)`.
//! In neutral regions the net current is ~10⁻⁹ of the drift and diffusion terms
//! that cancel in the bracket, so this keeps current conservation at round-off
//! level relative to the *net* current.

use super::bernoulli::{bernoulli, bernoulli_deriv};

/// Flux value and partial derivatives w.r.t. ψ_a, ψ_b, φ_a, φ_b (the carrier's
/// own quasi-Fermi potential).
#[derive(Clone, Copy, Debug, Default)]
pub struct EdgeFlux {
    pub j: f64,
    pub d_psi_a: f64,
    pub d_psi_b: f64,
    pub d_phi_a: f64,
    pub d_phi_b: f64,
}

impl EdgeFlux {
    #[inline]
    pub fn scale(mut self, s: f64) -> Self {
        self.j *= s;
        self.d_psi_a *= s;
        self.d_psi_b *= s;
        self.d_phi_a *= s;
        self.d_phi_b *= s;
        self
    }
}

/// Electron flux. `n`, `dn` are density and dn/dη at both ends (η = ψ − φ_n);
/// `dphi = φ_n,b − φ_n,a` selects the cancellation-free Boltzmann form.
#[inline]
pub fn electron(
    c: f64,
    psi_a: f64,
    psi_b: f64,
    n_a: f64,
    n_b: f64,
    dn_a: f64,
    dn_b: f64,
    dphi: Option<f64>,
) -> EdgeFlux {
    let d = psi_b - psi_a;
    let (bp, bm) = (bernoulli(d), bernoulli(-d));
    let (dbp, dbm) = (bernoulli_deriv(d), bernoulli_deriv(-d));
    EdgeFlux {
        j: match dphi {
            Some(df) => -c * bp * n_b * df.exp_m1(),
            None => c * (n_b * bp - n_a * bm),
        },
        d_psi_b: c * (dn_b * bp + n_b * dbp + n_a * dbm),
        d_psi_a: c * (-n_b * dbp - dn_a * bm - n_a * dbm),
        d_phi_b: -c * dn_b * bp,
        d_phi_a: c * dn_a * bm,
    }
}

/// Hole flux. `p`, `dp` are density and dp/dη at both ends (η = φ_p − ψ);
/// `dphi = φ_p,b − φ_p,a` selects the cancellation-free Boltzmann form.
#[inline]
pub fn hole(
    c: f64,
    psi_a: f64,
    psi_b: f64,
    p_a: f64,
    p_b: f64,
    dp_a: f64,
    dp_b: f64,
    dphi: Option<f64>,
) -> EdgeFlux {
    let d = psi_b - psi_a;
    let (bp, bm) = (bernoulli(d), bernoulli(-d));
    let (dbp, dbm) = (bernoulli_deriv(d), bernoulli_deriv(-d));
    EdgeFlux {
        j: match dphi {
            Some(df) => -c * bp * p_a * df.exp_m1(),
            None => c * (p_a * bp - p_b * bm),
        },
        d_psi_b: c * (p_a * dbp + dp_b * bm + p_b * dbm),
        d_psi_a: c * (-dp_a * bp - p_a * dbp - p_b * dbm),
        d_phi_a: c * dp_a * bp,
        d_phi_b: -c * dp_b * bm,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn n_of(psi: f64, phi: f64) -> f64 {
        (psi - phi).exp()
    }
    fn p_of(psi: f64, phi: f64) -> f64 {
        (phi - psi).exp()
    }

    #[test]
    fn zero_flux_in_equilibrium() {
        for &(a, b) in &[(0.0, 0.0), (-3.0, 5.0), (20.0, -15.0), (0.001, 0.002)] {
            let (na, nb) = (n_of(a, 0.0), n_of(b, 0.0));
            let e = electron(1.0, a, b, na, nb, na, nb, None);
            assert_eq!(electron(1.0, a, b, na, nb, na, nb, Some(0.0)).j, 0.0);
            assert!(e.j.abs() <= 1e-14 * na.max(nb), "J_n = {}", e.j);
            let (pa, pb) = (p_of(a, 0.0), p_of(b, 0.0));
            let h = hole(1.0, a, b, pa, pb, pa, pb, None);
            assert!(h.j.abs() <= 1e-14 * pa.max(pb), "J_p = {}", h.j);
        }
    }

    #[test]
    fn pure_diffusion_limit() {
        let e = electron(2.0, 0.0, 0.0, 1.0, 3.0, 1.0, 3.0, None);
        assert!((e.j - 4.0).abs() < 1e-15); // c (n_b - n_a)
        let h = hole(2.0, 0.0, 0.0, 1.0, 3.0, 1.0, 3.0, None);
        assert!((h.j + 4.0).abs() < 1e-15); // -c (p_b - p_a)
    }

    /// Hand-check the analytic Jacobian against finite differences.
    #[test]
    fn jacobian_matches_finite_differences() {
        let (pa, pb, fa, fb) = (0.7, -1.9, 0.3, 0.45);
        let fe = |pa: f64, pb: f64, fa: f64, fb: f64| {
            let (na, nb) = (n_of(pa, fa), n_of(pb, fb));
            electron(1.3, pa, pb, na, nb, na, nb, Some(fb - fa))
        };
        let fh = |pa: f64, pb: f64, fa: f64, fb: f64| {
            let (qa, qb) = (p_of(pa, fa), p_of(pb, fb));
            hole(1.3, pa, pb, qa, qb, qa, qb, Some(fb - fa))
        };
        let h = 1e-6;
        for (f, name) in [
            (&fe as &dyn Fn(f64, f64, f64, f64) -> EdgeFlux, "e"),
            (&fh, "h"),
        ] {
            let x = f(pa, pb, fa, fb);
            let checks = [
                (
                    (f(pa + h, pb, fa, fb).j - f(pa - h, pb, fa, fb).j) / (2.0 * h),
                    x.d_psi_a,
                ),
                (
                    (f(pa, pb + h, fa, fb).j - f(pa, pb - h, fa, fb).j) / (2.0 * h),
                    x.d_psi_b,
                ),
                (
                    (f(pa, pb, fa + h, fb).j - f(pa, pb, fa - h, fb).j) / (2.0 * h),
                    x.d_phi_a,
                ),
                (
                    (f(pa, pb, fa, fb + h).j - f(pa, pb, fa, fb - h).j) / (2.0 * h),
                    x.d_phi_b,
                ),
            ];
            for (k, (fd, an)) in checks.iter().enumerate() {
                assert!(
                    (fd - an).abs() < 1e-6 * (1.0 + an.abs()),
                    "{name} d{k}: fd {fd} analytic {an}"
                );
            }
        }
    }
}
