#![allow(clippy::needless_range_loop)]
//! Verification tests (spec §7): a hand-checked assembly on a tiny mesh and the
//! method of manufactured solutions (MMS) for the coupled Poisson /
//! Scharfetter–Gummel system, which must converge at second order.

use semisim_core::discretize::{assemble, Bc, Block, State, NV};
use semisim_core::linalg::{LinearSolver, LinearSolverKind, Triplets};
use semisim_core::material::Material;
use semisim_core::mesh::{FvMesh, Region};
use semisim_core::model::{Lifetimes, ModelSpec, Physics};
use semisim_core::scaling::Scaling;
use std::f64::consts::PI;

fn setup(xs_um: Vec<f64>) -> (FvMesh, Physics, Scaling) {
    let mat = Material::silicon(300.0);
    let s = Scaling::new(&mat);
    let n = xs_um.len();
    let mesh = FvMesh::tensor_1d(xs_um, vec![Region::Semiconductor; n - 1], |_| 1.0, &s);
    let models = ModelSpec {
        srh: false,
        ..Default::default()
    };
    let ph = Physics::new(&mesh, &mat, &s, &models, &Lifetimes::default());
    (mesh, ph, s)
}

/// Three nodes, linear potential, no carriers' charge imbalance contribution
/// checked by hand: Poisson rows are ε/h (ψ_{i±1} − ψ_i) plus V(p − n + C).
#[test]
fn hand_checked_three_node_assembly() {
    let (mesh, mut ph, s) = setup(vec![0.0, 0.1, 0.3]);
    ph.c = vec![0.0; 3];
    let h0 = s.len_um(0.1);
    let h1 = s.len_um(0.2);
    let mut st = State::zeros(3);
    st.psi = vec![0.0, 1.0, 3.0];
    let bc = Bc {
        fixed: vec![None; 9],
    };
    let mut res = vec![0.0; 9];
    let mut jac = Triplets::new(9);
    assemble(
        &mesh,
        &ph,
        &st,
        &bc,
        Block::Coupled,
        &mut res,
        Some(&mut jac),
    );
    // Middle node: (0-1)/h0 + (3-1)/h1 + V(p - n) with V = (h0+h1)/2
    let v = 0.5 * (h0 + h1);
    let n1 = (1.0f64).exp();
    let p1 = (-1.0f64).exp();
    let expect = -1.0 / h0 + 2.0 / h1 + v * (p1 - n1);
    // The flux terms (~1/h) cancel to a small net, so compare relative to them.
    assert!(
        (res[NV] - expect).abs() < 1e-12 * (1.0 / h0),
        "{} vs {}",
        res[NV],
        expect
    );
    // Jacobian dF_psi(1)/dpsi(0) = 1/h0, dF_psi(1)/dpsi(2) = 1/h1
    let get = |r: usize, c: usize| -> f64 {
        (0..jac.vals.len())
            .filter(|&k| jac.rows[k] as usize == r && jac.cols[k] as usize == c)
            .map(|k| jac.vals[k])
            .sum()
    };
    assert!((get(NV, 0) - 1.0 / h0).abs() < 1e-12 / h0);
    assert!((get(NV, 2 * NV) - 1.0 / h1).abs() < 1e-12 / h1);
    assert!((get(NV, NV) - (-1.0 / h0 - 1.0 / h1 - v * (p1 + n1))).abs() < 1e-9 * (1.0 / h0));
}

/// Manufactured solution in normalized units on ξ = x/L ∈ [0, 1].
struct Exact {
    l: f64,
    mu_n: f64,
    mu_p: f64,
}

impl Exact {
    fn psi(&self, x: f64) -> f64 {
        2.0 + (PI * x / self.l).sin()
    }
    fn dpsi(&self, x: f64) -> f64 {
        PI / self.l * (PI * x / self.l).cos()
    }
    fn d2psi(&self, x: f64) -> f64 {
        -(PI / self.l).powi(2) * (PI * x / self.l).sin()
    }
    fn phin(&self, x: f64) -> f64 {
        0.5 * (x / self.l).powi(2)
    }
    fn phip(&self, x: f64) -> f64 {
        -0.3 * x / self.l
    }
    fn n(&self, x: f64) -> f64 {
        (self.psi(x) - self.phin(x)).exp()
    }
    fn p(&self, x: f64) -> f64 {
        (self.phip(x) - self.psi(x)).exp()
    }
    /// Poisson source: ψ'' + p − n (C = 0).
    fn s_psi(&self, x: f64) -> f64 {
        self.d2psi(x) + self.p(x) - self.n(x)
    }
    /// dJ_n/dx with J_n = −μ n φ_n'.
    fn s_n(&self, x: f64) -> f64 {
        let dphin = x / (self.l * self.l);
        let d2phin = 1.0 / (self.l * self.l);
        let dn = self.n(x) * (self.dpsi(x) - dphin);
        -self.mu_n * (dn * dphin + self.n(x) * d2phin)
    }
    /// dJ_p/dx with J_p = −μ p φ_p'.
    fn s_p(&self, x: f64) -> f64 {
        let dphip = -0.3 / self.l;
        let dp = self.p(x) * (dphip - self.dpsi(x));
        -self.mu_p * dp * dphip
    }
}

/// 3-point Gauss–Legendre on [a, b].
fn gauss(f: impl Fn(f64) -> f64, a: f64, b: f64) -> f64 {
    let (m, r) = (0.5 * (a + b), 0.5 * (b - a));
    let k = (0.6f64).sqrt();
    r * (5.0 / 9.0 * f(m - r * k) + 8.0 / 9.0 * f(m) + 5.0 / 9.0 * f(m + r * k))
}

/// Solve the manufactured problem on the given grid; return max nodal errors (ψ, φ_n, φ_p).
fn mms_error(xs_um: Vec<f64>) -> [f64; 3] {
    let (mesh, mut ph, s) = setup(xs_um);
    let nn = mesh.n_nodes();
    ph.c = vec![0.0; nn];
    let x: Vec<f64> = mesh.xs_um.iter().map(|&u| s.len_um(u)).collect();
    let ex = Exact {
        l: x[nn - 1],
        mu_n: ph.mu_n_edge[0],
        mu_p: ph.mu_p_edge[0],
    };
    // Volume-integrated sources per control volume.
    let mut src = vec![0.0; nn * NV];
    for k in 0..nn {
        let a = if k > 0 { 0.5 * (x[k - 1] + x[k]) } else { x[k] };
        let b = if k + 1 < nn {
            0.5 * (x[k] + x[k + 1])
        } else {
            x[k]
        };
        src[k * NV] = gauss(|t| ex.s_psi(t), a, b);
        src[k * NV + 1] = gauss(|t| ex.s_n(t), a, b);
        src[k * NV + 2] = gauss(|t| ex.s_p(t), a, b);
    }
    let mut fixed = vec![None; nn * NV];
    for &k in &[0, nn - 1] {
        fixed[k * NV] = Some(ex.psi(x[k]));
        fixed[k * NV + 1] = Some(ex.phin(x[k]));
        fixed[k * NV + 2] = Some(ex.phip(x[k]));
    }
    let bc = Bc { fixed };
    let mut st = State::zeros(nn);
    for k in 0..nn {
        st.psi[k] = 2.0;
        st.set_phin(k, ex.phin(x[k]));
        st.set_phip(k, ex.phip(x[k]));
    }
    let mut lin = LinearSolver::new(LinearSolverKind::Auto, NV);
    let mut res = vec![0.0; nn * NV];
    let mut jac = Triplets::new(nn * NV);
    for _ in 0..50 {
        assemble(
            &mesh,
            &ph,
            &st,
            &bc,
            Block::Coupled,
            &mut res,
            Some(&mut jac),
        );
        for k in 1..nn - 1 {
            for v in 0..NV {
                res[k * NV + v] -= src[k * NV + v];
            }
        }
        let mut d: Vec<f64> = res.iter().map(|r| -r).collect();
        lin.solve(&mut jac, &mut d).unwrap();
        let m = d.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        for (i, v) in d.iter().enumerate() {
            st.add(i, *v);
        }
        if m < 1e-12 {
            break;
        }
    }
    let mut e = [0.0f64; 3];
    for k in 0..nn {
        e[0] = e[0].max((st.psi[k] - ex.psi(x[k])).abs());
        e[1] = e[1].max((st.phin_abs(k) - ex.phin(x[k])).abs());
        e[2] = e[2].max((st.phip_abs(k) - ex.phip(x[k])).abs());
    }
    e
}

fn orders(make: impl Fn(usize) -> Vec<f64>) -> Vec<[f64; 3]> {
    let errs: Vec<[f64; 3]> = [20usize, 40, 80, 160]
        .iter()
        .map(|&n| mms_error(make(n)))
        .collect();
    errs.windows(2)
        .map(|w| [0, 1, 2].map(|v| (w[0][v] / w[1][v]).log2()))
        .collect()
}

#[test]
fn mms_second_order_uniform_mesh() {
    let o = orders(|n| (0..=n).map(|i| i as f64 / n as f64).collect());
    let last = o.last().unwrap();
    for v in 0..3 {
        assert!(last[v] > 1.8 && last[v] < 2.3, "order {v}: {:?}", o);
    }
}

#[test]
fn mms_second_order_graded_mesh() {
    // Geometrically graded (ratio fixed under refinement: each interval split in two).
    let base: Vec<f64> = {
        let n = 20;
        let r: f64 = 1.08;
        let w: Vec<f64> = (0..n).map(|i| r.powi(i)).collect();
        let tot: f64 = w.iter().sum();
        let mut x = vec![0.0];
        for wi in w {
            x.push(x.last().unwrap() + wi / tot);
        }
        x
    };
    let o = orders(|n| semisim_core::mesh::refine::subdivide(&base, n / 20));
    let last = o.last().unwrap();
    for v in 0..3 {
        assert!(last[v] > 1.7, "order {v}: {:?}", o);
    }
}
