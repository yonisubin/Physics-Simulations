//! Block-tridiagonal LU (block Thomas algorithm) for 1D meshes.
//!
//! Unknowns are interleaved per node (`B` unknowns per node), so the Jacobian of
//! a 1D box discretization couples node `i` only to `i-1`, `i`, `i+1`. Diagonal
//! blocks are factorized with partial pivoting. Blocks live in fixed-size stack
//! arrays (B = 1 or 3), so the solve is allocation-free apart from the block
//! storage itself.

use super::{LinearSolveError, Triplets};

type Blk<const B: usize> = [[f64; B]; B];

/// In-place LU with partial pivoting of a B×B block.
#[inline]
fn lu_factor<const B: usize>(a: &mut Blk<B>, piv: &mut [usize; B]) -> Result<(), LinearSolveError> {
    for (k, p) in piv.iter_mut().enumerate() {
        *p = k;
    }
    for k in 0..B {
        let mut p = k;
        for r in k + 1..B {
            if a[r][k].abs() > a[p][k].abs() {
                p = r;
            }
        }
        let d = a[p][k];
        if d == 0.0 || !d.is_finite() {
            return Err(LinearSolveError("singular diagonal block".into()));
        }
        if p != k {
            a.swap(k, p);
            piv.swap(k, p);
        }
        for r in k + 1..B {
            let f = a[r][k] / d;
            a[r][k] = f;
            for c in k + 1..B {
                a[r][c] -= f * a[k][c];
            }
        }
    }
    Ok(())
}

/// Solve `LU x = P b` for a vector.
#[inline]
fn lu_solve_vec<const B: usize>(lu: &Blk<B>, piv: &[usize; B], x: &mut [f64]) {
    let mut t = [0.0; B];
    for r in 0..B {
        t[r] = x[piv[r]];
    }
    for r in 0..B {
        for k in 0..r {
            t[r] -= lu[r][k] * t[k];
        }
    }
    for r in (0..B).rev() {
        for k in r + 1..B {
            t[r] -= lu[r][k] * t[k];
        }
        t[r] /= lu[r][r];
    }
    x[..B].copy_from_slice(&t);
}

/// Solve for a block right-hand side (column by column).
#[inline]
fn lu_solve_blk<const B: usize>(lu: &Blk<B>, piv: &[usize; B], m: &mut Blk<B>) {
    for c in 0..B {
        let mut col = [0.0; B];
        for r in 0..B {
            col[r] = m[r][c];
        }
        lu_solve_vec(lu, piv, &mut col);
        for r in 0..B {
            m[r][c] = col[r];
        }
    }
}

fn solve_n<const B: usize>(a: &Triplets, rhs: &mut [f64]) -> Result<(), LinearSolveError> {
    let n = a.n;
    if !n.is_multiple_of(B) {
        return Err(LinearSolveError("size not a multiple of block size".into()));
    }
    let nb = n / B;
    let zero = [[0.0; B]; B];
    let mut lo = vec![zero; nb];
    let mut di = vec![zero; nb];
    let mut up = vec![zero; nb];
    for k in 0..a.vals.len() {
        let (r, c) = (a.rows[k] as usize, a.cols[k] as usize);
        let (nr, nc) = (r / B, c / B);
        let (rr, cc) = (r % B, c % B);
        if nc == nr {
            di[nr][rr][cc] += a.vals[k];
        } else if nc + 1 == nr {
            lo[nr][rr][cc] += a.vals[k];
        } else if nc == nr + 1 {
            up[nr][rr][cc] += a.vals[k];
        } else {
            return Err(LinearSolveError(format!(
                "entry ({r},{c}) outside block tridiagonal band"
            )));
        }
    }
    // Forward elimination: D'_i = D_i − L_i C_{i−1}, y_i = D'^-1 (r_i − L_i y_{i−1}),
    // C_i = D'^-1 U_i (stored in `up`).
    let mut piv = [0usize; B];
    for i in 0..nb {
        if i > 0 {
            let l = lo[i];
            let cp = up[i - 1];
            let (head, tail) = rhs.split_at_mut(i * B);
            let yp = &head[(i - 1) * B..];
            for r in 0..B {
                let mut s = 0.0;
                for k in 0..B {
                    s += l[r][k] * yp[k];
                }
                tail[r] -= s;
                for c in 0..B {
                    let mut s = 0.0;
                    for k in 0..B {
                        s += l[r][k] * cp[k][c];
                    }
                    di[i][r][c] -= s;
                }
            }
        }
        lu_factor(&mut di[i], &mut piv)?;
        let d = di[i];
        lu_solve_blk(&d, &piv, &mut up[i]);
        lu_solve_vec(&d, &piv, &mut rhs[i * B..(i + 1) * B]);
    }
    // Back substitution: x_i = y_i − C_i x_{i+1}
    for i in (0..nb.saturating_sub(1)).rev() {
        let (head, tail) = rhs.split_at_mut((i + 1) * B);
        let xn = &tail[..B];
        let xi = &mut head[i * B..];
        for r in 0..B {
            let mut s = 0.0;
            for k in 0..B {
                s += up[i][r][k] * xn[k];
            }
            xi[r] -= s;
        }
    }
    Ok(())
}

pub fn solve(a: &Triplets, b: usize, rhs: &mut [f64]) -> Result<(), LinearSolveError> {
    match b {
        1 => solve_n::<1>(a, rhs),
        2 => solve_n::<2>(a, rhs),
        3 => solve_n::<3>(a, rhs),
        _ => Err(LinearSolveError(format!("unsupported block size {b}"))),
    }
}
