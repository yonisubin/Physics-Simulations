//! Newton update damping.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Damping {
    None,
    /// Component-wise logarithmic limiting of updates larger than 1 kT/q:
    /// `δ → sign(δ) (1 + ln|δ|)`. Identity for small updates, so quadratic
    /// convergence is preserved near the solution.
    #[default]
    Logarithmic,
    /// Bank–Rose: scale the whole update by `t ∈ {1, 1/2, 1/4, …}` until the
    /// (equilibrated) residual decreases sufficiently.
    BankRose,
}

/// Apply logarithmic limiting in place; returns the max-abs *undamped* update.
pub fn logarithmic(delta: &mut [f64]) -> f64 {
    let mut m = 0.0f64;
    for d in delta.iter_mut() {
        let a = d.abs();
        m = m.max(a);
        if a > 1.0 {
            *d = d.signum() * (1.0 + a.ln());
        }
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
        assert_eq!(d[0], 0.5);
        assert!((d[1] + 1.0 + 2f64.ln()).abs() < 1e-15);
        assert!(d[2] < 6.0);
        assert_eq!(d[3], 1e-9);
    }
}
