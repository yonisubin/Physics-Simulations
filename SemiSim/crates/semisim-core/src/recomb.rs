//! Generation–recombination models (FR-3). All quantities normalized.

/// Shockley–Read–Hall parameters (normalized lifetimes and trap densities).
#[derive(Clone, Copy, Debug)]
pub struct Srh {
    pub tau_n: f64,
    pub tau_p: f64,
    pub n1: f64,
    pub p1: f64,
}

/// Auger coefficients (normalized).
#[derive(Clone, Copy, Debug)]
pub struct Auger {
    pub cn: f64,
    pub cp: f64,
}

/// Net recombination rate and its partial derivatives w.r.t. n and p.
#[derive(Clone, Copy, Debug, Default)]
pub struct Rate {
    pub r: f64,
    pub dr_dn: f64,
    pub dr_dp: f64,
}

#[inline]
pub fn srh(m: &Srh, n: f64, p: f64) -> Rate {
    let num = n * p - 1.0;
    let den = m.tau_p * (n + m.n1) + m.tau_n * (p + m.p1);
    let r = num / den;
    Rate {
        r,
        dr_dn: (p - r * m.tau_p) / den,
        dr_dp: (n - r * m.tau_n) / den,
    }
}

#[inline]
pub fn auger(m: &Auger, n: f64, p: f64) -> Rate {
    let num = n * p - 1.0;
    let c = m.cn * n + m.cp * p;
    Rate {
        r: c * num,
        dr_dn: m.cn * num + c * p,
        dr_dp: m.cp * num + c * n,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn srh_zero_in_equilibrium_and_derivatives() {
        let m = Srh {
            tau_n: 2.0,
            tau_p: 3.0,
            n1: 1.0,
            p1: 1.0,
        };
        assert_eq!(srh(&m, 1e5, 1e-5).r, 0.0);
        let (n, p) = (1e3, 2e2);
        let h = 1e-4;
        let r = srh(&m, n, p);
        let fdn = (srh(&m, n * (1.0 + h), p).r - srh(&m, n * (1.0 - h), p).r) / (2.0 * n * h);
        let fdp = (srh(&m, n, p * (1.0 + h)).r - srh(&m, n, p * (1.0 - h)).r) / (2.0 * p * h);
        assert!((fdn - r.dr_dn).abs() < 1e-6 * r.dr_dn.abs());
        assert!((fdp - r.dr_dp).abs() < 1e-6 * r.dr_dp.abs());
        // Low-level injection in p-type: R ≈ (n - n0)/tau_n
        let p0 = 1e6;
        let n0 = 1.0 / p0;
        let dn = 1e2;
        let r = srh(&m, n0 + dn, p0 + dn).r;
        assert!((r - dn / 2.0).abs() / (dn / 2.0) < 1e-3);
    }
}
