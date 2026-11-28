//! ILU(0)-preconditioned BiCGSTAB (optional back-end for large 2D meshes).

use super::{LinearSolveError, Triplets};

struct Csr {
    n: usize,
    ptr: Vec<usize>,
    idx: Vec<usize>,
    val: Vec<f64>,
    diag: Vec<usize>,
}

fn to_csr(a: &Triplets) -> Csr {
    let n = a.n;
    let m = a.vals.len();
    let mut order: Vec<usize> = (0..m).collect();
    order.sort_unstable_by_key(|&k| ((a.rows[k] as u64) << 32) | a.cols[k] as u64);
    let mut ptr = vec![0usize; n + 1];
    let mut idx: Vec<usize> = Vec::with_capacity(m);
    let mut val: Vec<f64> = Vec::with_capacity(m);
    let mut last: Option<(u32, u32)> = None;
    for &k in &order {
        let key = (a.rows[k], a.cols[k]);
        if last == Some(key) {
            *val.last_mut().unwrap() += a.vals[k];
        } else {
            idx.push(a.cols[k] as usize);
            val.push(a.vals[k]);
            ptr[a.rows[k] as usize + 1] += 1;
            last = Some(key);
        }
    }
    for r in 0..n {
        ptr[r + 1] += ptr[r];
    }
    let mut diag = vec![usize::MAX; n];
    for r in 0..n {
        for k in ptr[r]..ptr[r + 1] {
            if idx[k] == r {
                diag[r] = k;
            }
        }
    }
    Csr {
        n,
        ptr,
        idx,
        val,
        diag,
    }
}

/// In-place ILU(0) on the CSR pattern.
fn ilu0(a: &mut Csr) -> Result<(), LinearSolveError> {
    let n = a.n;
    let mut pos = vec![usize::MAX; n];
    for i in 0..n {
        for k in a.ptr[i]..a.ptr[i + 1] {
            pos[a.idx[k]] = k;
        }
        for k in a.ptr[i]..a.ptr[i + 1] {
            let j = a.idx[k];
            if j >= i {
                break;
            }
            let dj = a.diag[j];
            if dj == usize::MAX || a.val[dj] == 0.0 {
                return Err(LinearSolveError("ILU(0): zero pivot".into()));
            }
            let f = a.val[k] / a.val[dj];
            a.val[k] = f;
            for kk in dj + 1..a.ptr[j + 1] {
                let c = a.idx[kk];
                let p = pos[c];
                if p != usize::MAX && p >= a.ptr[i] && p < a.ptr[i + 1] {
                    a.val[p] -= f * a.val[kk];
                }
            }
        }
        for k in a.ptr[i]..a.ptr[i + 1] {
            pos[a.idx[k]] = usize::MAX;
        }
        if a.diag[i] == usize::MAX || a.val[a.diag[i]] == 0.0 {
            return Err(LinearSolveError("ILU(0): zero diagonal".into()));
        }
    }
    Ok(())
}

fn precond(m: &Csr, r: &[f64], z: &mut [f64]) {
    let n = m.n;
    for i in 0..n {
        let mut s = r[i];
        for k in m.ptr[i]..m.diag[i] {
            s -= m.val[k] * z[m.idx[k]];
        }
        z[i] = s;
    }
    for i in (0..n).rev() {
        let mut s = z[i];
        for k in m.diag[i] + 1..m.ptr[i + 1] {
            s -= m.val[k] * z[m.idx[k]];
        }
        z[i] = s / m.val[m.diag[i]];
    }
}

fn matvec(a: &Csr, x: &[f64], y: &mut [f64]) {
    for i in 0..a.n {
        let mut s = 0.0;
        for k in a.ptr[i]..a.ptr[i + 1] {
            s += a.val[k] * x[a.idx[k]];
        }
        y[i] = s;
    }
}

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

pub fn solve(t: &Triplets, rhs: &mut [f64]) -> Result<(), LinearSolveError> {
    let a = to_csr(t);
    let mut m = Csr {
        n: a.n,
        ptr: a.ptr.clone(),
        idx: a.idx.clone(),
        val: a.val.clone(),
        diag: a.diag.clone(),
    };
    ilu0(&mut m)?;
    let n = a.n;
    let b = rhs.to_vec();
    let bnorm = dot(&b, &b).sqrt().max(1e-300);
    let mut x = vec![0.0; n];
    let mut r = b.clone();
    let r0 = r.clone();
    let (mut rho, mut alpha, mut omega) = (1.0, 1.0, 1.0);
    let mut v = vec![0.0; n];
    let mut p = vec![0.0; n];
    let mut phat = vec![0.0; n];
    let mut s = vec![0.0; n];
    let mut shat = vec![0.0; n];
    let mut tt = vec![0.0; n];
    for _ in 0..2000 {
        let rho_new = dot(&r0, &r);
        if rho_new.abs() < 1e-300 {
            break;
        }
        let beta = (rho_new / rho) * (alpha / omega);
        rho = rho_new;
        for i in 0..n {
            p[i] = r[i] + beta * (p[i] - omega * v[i]);
        }
        precond(&m, &p, &mut phat);
        matvec(&a, &phat, &mut v);
        alpha = rho / dot(&r0, &v);
        for i in 0..n {
            s[i] = r[i] - alpha * v[i];
        }
        if dot(&s, &s).sqrt() / bnorm < 1e-13 {
            for i in 0..n {
                x[i] += alpha * phat[i];
            }
            rhs.copy_from_slice(&x);
            return Ok(());
        }
        precond(&m, &s, &mut shat);
        matvec(&a, &shat, &mut tt);
        omega = dot(&tt, &s) / dot(&tt, &tt);
        for i in 0..n {
            x[i] += alpha * phat[i] + omega * shat[i];
            r[i] = s[i] - omega * tt[i];
        }
        if dot(&r, &r).sqrt() / bnorm < 1e-13 {
            rhs.copy_from_slice(&x);
            return Ok(());
        }
    }
    Err(LinearSolveError("BiCGSTAB did not converge".into()))
}
