//! Gummel (decoupled) iteration.
//!
//! Each outer iteration solves (1) nonlinear Poisson for ψ with φ_n, φ_p frozen,
//! (2) the electron continuity equation, linear in n for fixed ψ (recombination
//! linearized around the previous iterate), (3) the hole equation likewise.
//! Robust at low bias and from poor initial guesses; slow when coupling is strong.

use super::{newton, Convergence, SolverOptions};
use crate::discretize::{edge_fluxes, Bc, Block, State, NV};
use crate::linalg::{LinearSolver, Triplets};
use crate::mesh::FvMesh;
use crate::model::Physics;
use crate::recomb;

/// Recombination linearized as `R ≈ α·x − β` in the carrier `x` being solved.
fn linear_r(ph: &Physics, n: f64, p: f64, electrons: bool) -> (f64, f64) {
    let (mut alpha, mut beta) = (0.0, 0.0);
    if let Some(m) = &ph.srh {
        let den = m.tau_p * (n + m.n1) + m.tau_n * (p + m.p1);
        alpha += if electrons { p } else { n } / den;
        beta += 1.0 / den;
    }
    if let Some(m) = &ph.auger {
        let c = m.cn * n + m.cp * p;
        alpha += c * if electrons { p } else { n };
        beta += c;
    }
    let _ = recomb::srh;
    (alpha, beta)
}

/// Solve one carrier continuity equation for fixed ψ; updates φ_n or φ_p.
fn continuity(
    mesh: &FvMesh,
    ph: &Physics,
    st: &mut State,
    bc: &Bc,
    electrons: bool,
    lin: &mut LinearSolver,
) -> Result<f64, String> {
    let nn = mesh.n_nodes();
    let off = if electrons { 1 } else { 2 };
    let mut a = Triplets::with_capacity(nn, 8 * nn);
    let mut rhs = vec![0.0; nn];
    let fixed = |k: usize| bc.fixed[k * NV + off];
    let free = |k: usize| mesh.semi[k] && mesh.active[k] && fixed(k).is_none();
    for (ei, e) in mesh.edges.iter().enumerate() {
        if e.si_coef <= 0.0 {
            continue;
        }
        // Coefficients from the flux with unit densities: J = cb*x_b - ca*x_a (electrons)
        let (fe, fh) = edge_fluxes(ph, st, mesh, ei);
        let (fl, d) = if electrons {
            (fe, st.psi[e.b] - st.psi[e.a])
        } else {
            (fh, st.psi[e.b] - st.psi[e.a])
        };
        // Recover mobility·coef from the full flux using the Bernoulli weights.
        use crate::discretize::bernoulli::bernoulli as bf;
        let (bp, bm) = (bf(d), bf(-d));
        let (xa, xb) = if electrons {
            (st.n(ph, e.a).0, st.n(ph, e.b).0)
        } else {
            (st.p(ph, e.a).0, st.p(ph, e.b).0)
        };
        // Effective c = J / [..] (field-dependent mobility lagged).
        let bracket = if electrons {
            xb * bp - xa * bm
        } else {
            xa * bp - xb * bm
        };
        let c = if bracket.abs() > 1e-300 && fl.j != 0.0 {
            fl.j / bracket
        } else {
            e.si_coef
                * if electrons {
                    ph.mu_n_edge[ei]
                } else {
                    ph.mu_p_edge[ei]
                }
        };
        // electrons: J_ab = c(bp x_b - bm x_a); holes: J_ab = c(bp x_a - bm x_b)
        let (ca, cb) = if electrons {
            (-c * bm, c * bp)
        } else {
            (c * bp, -c * bm)
        };
        for (row, sgn) in [(e.a, 1.0), (e.b, -1.0)] {
            if free(row) {
                a.add(row, e.a, sgn * ca);
                a.add(row, e.b, sgn * cb);
            }
        }
    }
    for k in 0..nn {
        if free(k) {
            let v = mesh.vol_si[k];
            let (n, p) = (st.n(ph, k).0, st.p(ph, k).0);
            let (alpha, beta) = linear_r(ph, n, p, electrons);
            if electrons {
                // Σ J − V(αn − β) = 0
                a.add(k, k, -v * alpha);
                rhs[k] = -v * beta;
            } else {
                // Σ J + V(αp − β) = 0
                a.add(k, k, v * alpha);
                rhs[k] = v * beta;
            }
        } else {
            a.add(k, k, 1.0);
            rhs[k] = if !mesh.semi[k] || !mesh.active[k] {
                1.0
            } else {
                let phi = fixed(k).unwrap();
                if electrons {
                    ph.stats.electron(st.psi[k] - phi).0
                } else {
                    ph.stats.hole(phi - st.psi[k]).0
                }
            };
        }
    }
    lin.solve(&mut a, &mut rhs).map_err(|e| e.0)?;
    let mut upd = 0.0f64;
    for k in 0..nn {
        if !(mesh.semi[k] && mesh.active[k]) {
            continue;
        }
        let x = rhs[k].max(1e-300);
        let new_phi = if electrons {
            st.psi[k] - ph.stats.electron_eta(x)
        } else {
            st.psi[k] + ph.stats.hole_eta(x)
        };
        let old = if electrons {
            st.phin_abs(k)
        } else {
            st.phip_abs(k)
        };
        upd = upd.max((new_phi - old).abs());
        if electrons {
            st.set_phin(k, new_phi);
        } else {
            st.set_phip(k, new_phi);
        }
    }
    Ok(upd)
}

pub fn solve(
    mesh: &FvMesh,
    ph: &Physics,
    st: &mut State,
    bc: &Bc,
    opts: &SolverOptions,
    lin_poisson: &mut LinearSolver,
    lin_scalar: &mut LinearSolver,
    max_outer: u32,
) -> Convergence {
    let backup = st.clone();
    let mut conv = Convergence {
        method: "gummel".into(),
        ..Default::default()
    };
    let mut popts = opts.clone();
    popts.tolerance = opts.tolerance.max(1e-11);
    for it in 1..=max_outer {
        let psi_old = st.psi.clone();
        let pc = newton::solve(mesh, ph, st, bc, Block::Poisson, &popts, lin_poisson);
        if !pc.converged {
            conv.message = format!("Gummel Poisson step failed: {}", pc.message);
            *st = backup;
            return conv;
        }
        let dpsi = st
            .psi
            .iter()
            .zip(&psi_old)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0, f64::max);
        let dn = match continuity(mesh, ph, st, bc, true, lin_scalar) {
            Ok(v) => v,
            Err(e) => {
                conv.message = e;
                *st = backup;
                return conv;
            }
        };
        let dp = match continuity(mesh, ph, st, bc, false, lin_scalar) {
            Ok(v) => v,
            Err(e) => {
                conv.message = e;
                *st = backup;
                return conv;
            }
        };
        let u = dpsi.max(dn).max(dp);
        conv.iterations = it;
        conv.update_norm = u;
        conv.history.push(u);
        if !u.is_finite() {
            break;
        }
        if u < opts.tolerance.max(1e-8) {
            conv.converged = true;
            break;
        }
    }
    if !conv.converged {
        conv.message = "Gummel iteration did not converge".into();
        return conv;
    }
    conv.residuals = crate::discretize::residual_norms(mesh, ph, st, bc);
    conv
}
