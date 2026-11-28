//! The Bernoulli function `B(x) = x / (e^x - 1)` and its derivative (FR-8).
//!
//! `B` appears in every Scharfetter–Gummel flux. Naive evaluation fails near
//! `x = 0` (0/0) and for large `|x|` (overflow), so we switch between a Taylor
//! series, the `expm1` form and asymptotic forms.

const SERIES: f64 = 1e-2;
const LARGE: f64 = 40.0;

/// `B(x) = x / (e^x - 1)`, accurate to ~1 ulp-ish relative error for all finite x.
#[inline]
pub fn bernoulli(x: f64) -> f64 {
    let ax = x.abs();
    if ax < SERIES {
        let x2 = x * x;
        1.0 - 0.5 * x + x2 / 12.0 * (1.0 - x2 / 60.0 * (1.0 - x2 / 42.0))
    } else if x > LARGE {
        // e^x - 1 == e^x in double precision.
        x * (-x).exp()
    } else if x < -LARGE {
        // e^x is negligible next to 1.
        -x
    } else {
        x / x.exp_m1()
    }
}

/// `dB/dx`.
#[inline]
pub fn bernoulli_deriv(x: f64) -> f64 {
    let ax = x.abs();
    if ax < SERIES {
        let x2 = x * x;
        -0.5 + x / 6.0 * (1.0 - x2 / 30.0 * (1.0 - x2 / 28.0))
    } else if x > LARGE {
        (1.0 - x) * (-x).exp()
    } else if x < -LARGE {
        -1.0
    } else {
        let em1 = x.exp_m1();
        let ex = em1 + 1.0;
        (em1 - x * ex) / (em1 * em1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reference evaluation in a way that is accurate but slow: for moderate x use
    /// the exact formula with expm1; this checks the branch joins.
    fn reference(x: f64) -> f64 {
        if x == 0.0 {
            1.0
        } else {
            x / x.exp_m1()
        }
    }

    #[test]
    fn value_at_zero_and_symmetry() {
        assert_eq!(bernoulli(0.0), 1.0);
        // B(-x) = B(x) + x
        for &x in &[1e-12, 1e-6, 1e-3, 0.5, 3.0, 30.0, 39.9, 40.1, 300.0] {
            let lhs = bernoulli(-x);
            let rhs = bernoulli(x) + x;
            assert!(
                (lhs - rhs).abs() <= 1e-13 * rhs.abs().max(1.0),
                "x={x}: {lhs} vs {rhs}"
            );
        }
    }

    #[test]
    fn accurate_across_range() {
        // |x| from 1e-12 to 1e3, both signs (spec §7).
        let mut x = 1e-12;
        while x <= 1e3 {
            for &s in &[1.0, -1.0] {
                let v = s * x;
                let b = bernoulli(v);
                assert!(b.is_finite() && b >= 0.0, "B({v}) = {b}");
                if v.abs() > 2e-2 && v.abs() < 35.0 {
                    let r = reference(v);
                    assert!(((b - r) / r).abs() < 1e-13, "B({v}) = {b} ref {r}");
                }
                if v.abs() < 1e-8 {
                    assert!((b - (1.0 - v / 2.0)).abs() < 1e-15);
                }
            }
            x *= 1.7;
        }
        // Asymptotics
        assert!((bernoulli(-1e3) - 1e3).abs() < 1e-9);
        assert!(bernoulli(1e3) == 1e3 * (-1e3f64).exp());
    }

    #[test]
    fn branch_continuity() {
        for &b in &[SERIES, LARGE] {
            for &s in &[1.0, -1.0] {
                let lo = bernoulli(s * b * (1.0 - 1e-12));
                let hi = bernoulli(s * b * (1.0 + 1e-12));
                assert!(((lo - hi) / lo).abs() < 1e-10, "jump at {}", s * b);
                let dlo = bernoulli_deriv(s * b * (1.0 - 1e-12));
                let dhi = bernoulli_deriv(s * b * (1.0 + 1e-12));
                assert!(
                    (dlo - dhi).abs() < 1e-10 * dlo.abs().max(1e-300) + 1e-14,
                    "deriv jump at {}",
                    s * b
                );
            }
        }
    }

    #[test]
    fn derivative_matches_finite_difference() {
        for &x in &[-30.0, -5.0, -0.3, -0.005, 0.0, 0.004, 0.2, 2.0, 15.0, 38.0] {
            let h = 1e-6 * (1.0 + f64::abs(x));
            let fd = (bernoulli(x + h) - bernoulli(x - h)) / (2.0 * h);
            let d = bernoulli_deriv(x);
            assert!(
                (fd - d).abs() < 1e-7 * (1.0 + d.abs()),
                "x={x}: fd {fd} vs {d}"
            );
        }
    }
}
