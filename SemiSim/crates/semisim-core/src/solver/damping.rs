//! Newton update damping.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Damping {
    None,
    /// Logarithmic limiting: when the largest component `m` exceeds 1 kT/q the
    /// whole update is scaled by `(1 + ln m)/m`. The direction is preserved
    /// (component-wise limiting distorts the linear oxide potential and the
    /// ψ/φ consistency), and small updates are untouched, so quadratic
    /// convergence is kept near the solution.
    #[default]
    Logarithmic,
    /// Bank–Rose: scale the whole update by `t ∈ {1, 1/2, 1/4, …}` until the
    /// (equilibrated) residual decreases sufficiently.
    BankRose,
}

/// Apply logarithmic limiting in place; returns the max-abs *undamped* update.
pub fn logarithmic(delta: &mut [f64]) -> f64 {
    let m = delta.iter().fold(0.0f64, |m, d| m.max(d.abs()));
    if m > 1.0 {
        let t = (1.0 + m.ln()) / m;
        delta.iter_mut().for_each(|d| *d *= t);
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn log_damping_limits_large_updates() {
        let mut d = vec![0.5, -2.0, 100.0, 1e-9];
        let m = logarithmic(&mut d);
        assert_eq!(m, 100.0);
        let t = (1.0 + 100f64.ln()) / 100.0;
        assert!((d[2] - 100.0 * t).abs() < 1e-12);
        assert!((d[1] + 2.0 * t).abs() < 1e-15);
        let mut small = vec![0.5, -0.9];
        logarithmic(&mut small);
        assert_eq!(small, vec![0.5, -0.9]);
    }
}
