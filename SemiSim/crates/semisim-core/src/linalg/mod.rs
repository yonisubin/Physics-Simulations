//! Linear solvers (FR-10).
//!
//! * 1D meshes: block-tridiagonal LU (block Thomas algorithm), O(N).
//! * 2D meshes: sparse direct LU (faer, COLAMD ordering, cached symbolic
//!   factorization) or, optionally, ILU(0)-preconditioned BiCGSTAB.
//!
//! All solvers take a triplet matrix; duplicate entries are summed. Rows are
//! equilibrated (scaled by their max-abs entry) before factorization.

pub mod block_tridiag;
pub mod iterative;
pub mod sparse;

use serde::{Deserialize, Serialize};

/// A square matrix under assembly.
#[derive(Clone, Debug, Default)]
pub struct Triplets {
    pub n: usize,
    pub rows: Vec<u32>,
    pub cols: Vec<u32>,
    pub vals: Vec<f64>,
}

impl Triplets {
    pub fn new(n: usize) -> Self {
        Triplets {
            n,
            ..Default::default()
        }
    }
    pub fn with_capacity(n: usize, cap: usize) -> Self {
        Triplets {
            n,
            rows: Vec::with_capacity(cap),
            cols: Vec::with_capacity(cap),
            vals: Vec::with_capacity(cap),
        }
    }
    #[inline]
    pub fn add(&mut self, r: usize, c: usize, v: f64) {
        self.rows.push(r as u32);
        self.cols.push(c as u32);
        self.vals.push(v);
    }
    pub fn clear(&mut self) {
        self.rows.clear();
        self.cols.clear();
        self.vals.clear();
    }
    /// y = A x
    pub fn matvec(&self, x: &[f64]) -> Vec<f64> {
        let mut y = vec![0.0; self.n];
        for k in 0..self.vals.len() {
            y[self.rows[k] as usize] += self.vals[k] * x[self.cols[k] as usize];
        }
        y
    }
    /// Scale each row by `1/max|a_ij|` (and the rhs accordingly).
    pub fn equilibrate(&mut self, rhs: &mut [f64]) {
        let mut m = vec![0.0f64; self.n];
        for k in 0..self.vals.len() {
            let r = self.rows[k] as usize;
            m[r] = m[r].max(self.vals[k].abs());
        }
        for v in m.iter_mut() {
            *v = if *v > 0.0 { 1.0 / *v } else { 1.0 };
        }
        for k in 0..self.vals.len() {
            self.vals[k] *= m[self.rows[k] as usize];
        }
        for (r, s) in rhs.iter_mut().zip(&m) {
            *r *= s;
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LinearSolverKind {
    /// Block tridiagonal in 1D, sparse LU in 2D.
    #[default]
    Auto,
    SparseLu,
    Bicgstab,
}

#[derive(Debug, Clone)]
pub struct LinearSolveError(pub String);

/// Stateful solver: keeps symbolic factorizations between Newton iterations.
pub struct LinearSolver {
    pub kind: LinearSolverKind,
    /// Block size for the tridiagonal solver (unknowns per node) or 0 if the
    /// matrix is not block tridiagonal.
    pub block: usize,
    sparse: sparse::SparseLuCache,
}

impl LinearSolver {
    pub fn new(kind: LinearSolverKind, block_tridiagonal_block: usize) -> Self {
        LinearSolver {
            kind,
            block: block_tridiagonal_block,
            sparse: sparse::SparseLuCache::default(),
        }
    }

    /// Solve `A x = rhs` in place (`rhs` becomes `x`).
    pub fn solve(&mut self, a: &mut Triplets, rhs: &mut [f64]) -> Result<(), LinearSolveError> {
        a.equilibrate(rhs);
        let r = match (self.kind, self.block) {
            (LinearSolverKind::Auto, b) if b > 0 => block_tridiag::solve(a, b, rhs),
            (LinearSolverKind::Bicgstab, _) => iterative::solve(a, rhs),
            _ => self.sparse.solve(a, rhs),
        };
        if rhs.iter().any(|v| !v.is_finite()) {
            return Err(LinearSolveError("non-finite solution".into()));
        }
        r
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Random-ish 1D block tridiagonal system solved by all three back-ends.
    fn system(nodes: usize, b: usize) -> (Triplets, Vec<f64>) {
        let n = nodes * b;
        let mut t = Triplets::new(n);
        let mut seed = 12345u64;
        let mut rnd = || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((seed >> 33) as f64) / (1u64 << 31) as f64 - 0.5
        };
        for k in 0..nodes {
            for c in 0..b {
                for d in 0..b {
                    let v = if c == d { 6.0 } else { rnd() };
                    t.add(k * b + c, k * b + d, v);
                }
                if k > 0 {
                    t.add(k * b + c, (k - 1) * b + c, -1.0 + 0.2 * rnd());
                }
                if k + 1 < nodes {
                    t.add(k * b + c, (k + 1) * b + (c + 1) % b, -1.0 + 0.2 * rnd());
                }
            }
        }
        let x: Vec<f64> = (0..n).map(|i| (i as f64 * 0.37).sin() * 1e3).collect();
        let rhs = t.matvec(&x);
        (t, rhs.into_iter().chain(x).collect())
    }

    #[test]
    fn backends_agree() {
        for kind in [
            LinearSolverKind::Auto,
            LinearSolverKind::SparseLu,
            LinearSolverKind::Bicgstab,
        ] {
            let (mut t, both) = system(200, 3);
            let n = t.n;
            let (rhs, x) = both.split_at(n);
            let mut sol = rhs.to_vec();
            let mut s = LinearSolver::new(kind, 3);
            s.solve(&mut t, &mut sol).unwrap();
            let err = sol
                .iter()
                .zip(x)
                .map(|(a, b)| (a - b).abs())
                .fold(0.0, f64::max);
            assert!(err < 1e-6, "{kind:?}: err {err}");
        }
    }
}
