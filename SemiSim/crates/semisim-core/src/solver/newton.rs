//! Fully coupled, damped Newton–Raphson.

use super::{damping, Convergence, Damping, SolverOptions};
use crate::discretize::{self, assemble, Bc, Block, State, NV};
use crate::linalg::{LinearSolver, Triplets};
use crate::mesh::FvMesh;
use crate::model::Physics;

/// Scaled residual metric used by Bank–Rose damping: residual divided by the
/// Jacobian row max-abs.
fn scaled_norm(res: &[f64], rowmax: &[f64]) -> f64 {
    res.iter()
        .zip(rowmax)
        .map(|(r, m)| (r / m).powi(2))
        .sum::<f64>()
        .sqrt()
}

fn row_max(j: &Triplets) -> Vec<f64> {
    let mut m = vec![0.0f64; j.n];
    for k in 0..j.vals.len() {
        let r = j.rows[k] as usize;
        m[r] = m[r].max(j.vals[k].abs());
    }
    m.iter().map(|v| if *v > 0.0 { *v } else { 1.0 }).collect()
}

/// Newton iteration on `block` (coupled system or Poisson only). On failure the
/// state is restored to its input value.
pub fn solve(
    mesh: &FvMesh,
    ph: &Physics,
    st: &mut State,
    bc: &Bc,
    block: Block,
    opts: &SolverOptions,
    lin: &mut LinearSolver,
) -> Convergence {
    let n = mesh.n_nodes() * NV;
    st.fold();
    let backup = st.clone();
    let mut res = vec![0.0; n];
    let mut jac = Triplets::with_capacity(n, 24 * n);
    let mut conv = Convergence {
        method: if block == Block::Coupled {
            "newton"
        } else {
            "poisson"
        }
        .into(),
        ..Default::default()
    };
    let mut polish = 0u32;
    let mut last_norm = f64::INFINITY;
    for it in 1..=opts.max_iterations + 2 {
        // Polishing iterations after convergence re-use the last factorization
        // (chord steps) when the back-end supports it: they only need to remove
        // round-off-level residuals, so a fresh LU would be wasted.
        if conv.converged {
            assemble(mesh, ph, st, bc, block, &mut res, None);
            let mut delta: Vec<f64> = res.iter().map(|r| -r).collect();
            if lin.resolve(&mut delta) {
                let norm = delta.iter().fold(0.0f64, |m, d| m.max(d.abs()));
                for (i, d) in delta.iter().enumerate() {
                    st.add(i, *d);
                }
                conv.iterations = it;
                conv.history.push(norm);
                polish += 1;
                if polish >= 2 || norm < 1e-14 {
                    break;
                }
                continue;
            }
        }
        assemble(mesh, ph, st, bc, block, &mut res, Some(&mut jac));
        let rowmax = if opts.damping == Damping::BankRose {
            row_max(&jac)
        } else {
            Vec::new()
        };
        let mut delta: Vec<f64> = res.iter().map(|r| -r).collect();
        if let Err(e) = lin.solve(&mut jac, &mut delta) {
            conv.message = format!("linear solve failed: {}", e.0);
            *st = backup;
            return conv;
        }
        let raw_norm = delta.iter().fold(0.0f64, |m, d| m.max(d.abs()));
        match opts.damping {
            Damping::None => {}
            Damping::Logarithmic => {
                damping::logarithmic(&mut delta);
            }
            Damping::BankRose => {
                let f0 = scaled_norm(&res, &rowmax);
                let mut t = 1.0;
                let base = st.clone();
                let mut trial = vec![0.0; n];
                loop {
                    *st = base.clone();
                    for (i, d) in delta.iter().enumerate() {
                        st.add(i, t * d);
                    }
                    assemble(mesh, ph, st, bc, block, &mut trial, None);
                    let f1 = scaled_norm(&trial, &rowmax);
                    if f1.is_finite() && (f1 <= (1.0 - 0.5 * t) * f0 || t < 1e-3) {
                        break;
                    }
                    t *= 0.5;
                }
                *st = base;
                delta.iter_mut().for_each(|d| *d *= t);
            }
        }
        for (i, d) in delta.iter().enumerate() {
            st.add(i, *d);
        }
        // Keep the quasi-Fermi increments small so the final corrections are
        // resolved below ulp(φ) (see `State`).
        if raw_norm > 1e-7 {
            st.fold();
        }
        conv.iterations = it;
        conv.update_norm = raw_norm;
        conv.history.push(raw_norm);
        if !raw_norm.is_finite() || raw_norm > 1e4 {
            conv.message = "diverged".into();
            *st = backup;
            return conv;
        }
        // Once converged, polish with up to two extra (quadratically converging)
        // iterations: tiny net currents are differences of huge drift and
        // diffusion terms, so terminal currents need the solution to ~round-off.
        if conv.converged {
            polish += 1;
            if polish >= 2 || raw_norm < 1e-14 || raw_norm > 0.1 * last_norm {
                break;
            }
        } else if raw_norm < opts.tolerance {
            conv.converged = true;
            if raw_norm < 1e-14 {
                break;
            }
        }
        last_norm = raw_norm;
    }
    if !conv.converged {
        conv.message = format!("no convergence in {} iterations", opts.max_iterations);
        *st = backup;
        return conv;
    }
    conv.residuals = discretize::residual_norms(mesh, ph, st, bc);
    conv
}
