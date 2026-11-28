//! Sparse direct LU via faer, with the symbolic factorization (COLAMD ordering,
//! elimination structure) cached across solves that share a sparsity pattern.

use super::{LinearSolveError, Triplets};
use faer::linalg::solvers::Solve;
use faer::sparse::linalg::solvers::{Lu, SymbolicLu};
use faer::sparse::{SparseColMat, SymbolicSparseColMat};
use faer::Col;

#[derive(Default)]
pub struct SparseLuCache {
    fingerprint: u64,
    pattern: Option<Pattern>,
    symbolic: Option<SymbolicLu<usize>>,
    last: Option<Lu<usize, f64>>,
}

struct Pattern {
    symbolic: SymbolicSparseColMat<usize>,
    /// For every triplet, the slot in the CSC value array it accumulates into.
    slot: Vec<usize>,
    nnz: usize,
}

fn fingerprint(a: &Triplets) -> u64 {
    // FNV-1a over the index arrays.
    let mut h: u64 = 0xcbf29ce484222325;
    let mut mix = |v: u64| {
        h ^= v;
        h = h.wrapping_mul(0x100000001b3);
    };
    mix(a.n as u64);
    mix(a.vals.len() as u64);
    for k in 0..a.rows.len() {
        mix(((a.rows[k] as u64) << 32) | a.cols[k] as u64);
    }
    h
}

fn build_pattern(a: &Triplets) -> Result<Pattern, LinearSolveError> {
    let n = a.n;
    let m = a.vals.len();
    let mut order: Vec<usize> = (0..m).collect();
    order.sort_unstable_by_key(|&k| ((a.cols[k] as u64) << 32) | a.rows[k] as u64);
    let mut col_ptr = vec![0usize; n + 1];
    let mut row_idx = Vec::with_capacity(m);
    let mut slot = vec![0usize; m];
    let mut last: Option<(u32, u32)> = None;
    for &k in &order {
        let key = (a.cols[k], a.rows[k]);
        if last != Some(key) {
            row_idx.push(a.rows[k] as usize);
            col_ptr[a.cols[k] as usize + 1] += 1;
            last = Some(key);
        }
        slot[k] = row_idx.len() - 1;
    }
    for c in 0..n {
        col_ptr[c + 1] += col_ptr[c];
    }
    let nnz = row_idx.len();
    let symbolic = SymbolicSparseColMat::new_checked(n, n, col_ptr, None, row_idx);
    Ok(Pattern {
        symbolic,
        slot,
        nnz,
    })
}

impl SparseLuCache {
    pub fn solve(&mut self, a: &Triplets, rhs: &mut [f64]) -> Result<(), LinearSolveError> {
        let fp = fingerprint(a);
        if self.pattern.is_none() || fp != self.fingerprint {
            let p = build_pattern(a)?;
            let sym = SymbolicLu::try_new(p.symbolic.as_ref())
                .map_err(|e| LinearSolveError(format!("symbolic LU failed: {e:?}")))?;
            self.pattern = Some(p);
            self.symbolic = Some(sym);
            self.fingerprint = fp;
        }
        let p = self.pattern.as_ref().unwrap();
        let mut vals = vec![0.0; p.nnz];
        for k in 0..a.vals.len() {
            vals[p.slot[k]] += a.vals[k];
        }
        let mat = SparseColMat::new(p.symbolic.clone(), vals);
        let lu = Lu::try_new_with_symbolic(self.symbolic.clone().unwrap(), mat.as_ref())
            .map_err(|e| LinearSolveError(format!("numeric LU failed: {e:?}")))?;
        let b = Col::<f64>::from_fn(a.n, |i| rhs[i]);
        let x = lu.solve(&b);
        for i in 0..a.n {
            rhs[i] = x[i];
        }
        self.last = Some(lu);
        Ok(())
    }

    /// Solve with the last numeric factorization.
    pub fn resolve(&mut self, rhs: &mut [f64]) -> bool {
        let Some(lu) = &self.last else { return false };
        let b = Col::<f64>::from_fn(rhs.len(), |i| rhs[i]);
        let x = lu.solve(&b);
        for (i, r) in rhs.iter_mut().enumerate() {
            *r = x[i];
        }
        true
    }
}
