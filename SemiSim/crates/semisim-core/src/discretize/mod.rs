//! Finite-volume assembly of the drift-diffusion system.
//!
//! Unknowns per node `k` (normalized, interleaved): `3k` = ψ, `3k+1` = φ_n,
//! `3k+2` = φ_p, with `n = n(ψ − φ_n)`, `p = p(φ_p − ψ)`. Using quasi-Fermi
//! potentials keeps densities positive for any Newton update.
//!
//! Residuals per node (box method):
//!
//! * Poisson: `Σ_e ε_e (ψ_b − ψ_a) + V_si (p − n + C) + Q_f = 0`
//! * electrons: `Σ_e J_n,e − V_si R = 0`   (∇·J_n = qR)
//! * holes:     `Σ_e J_p,e + V_si R = 0`   (∇·J_p = −qR)

pub mod bernoulli;
pub mod sg;

use crate::linalg::Triplets;
use crate::mesh::FvMesh;
use crate::mobility;
use crate::model::Physics;
use crate::recomb::{self, Rate};

pub const NV: usize = 3;

/// Solution state (normalized).
///
/// Quasi-Fermi potentials are stored as `reference + increment`
/// (`φ_n = rn + phin`). Newton only updates the increments, and edge
/// differences are formed as `(rn_b − rn_a) + (phin_b − phin_a)`, so the
/// tiny majority-carrier quasi-Fermi drops in neutral regions (~10⁻¹⁰ kT/q)
/// are resolved far below the ulp of φ itself. Without this, the residual
/// floor `G·ulp(φ)` (G = majority conductance) limits current conservation
/// at low current densities.
#[derive(Clone, Debug, Default)]
pub struct State {
    pub psi: Vec<f64>,
    pub phin: Vec<f64>,
    pub phip: Vec<f64>,
    pub rn: Vec<f64>,
    pub rp: Vec<f64>,
}

impl State {
    pub fn zeros(n: usize) -> Self {
        State {
            psi: vec![0.0; n],
            phin: vec![0.0; n],
            phip: vec![0.0; n],
            rn: vec![0.0; n],
            rp: vec![0.0; n],
        }
    }
    pub fn n(&self, ph: &Physics, k: usize) -> (f64, f64) {
        ph.stats.electron((self.psi[k] - self.rn[k]) - self.phin[k])
    }
    pub fn p(&self, ph: &Physics, k: usize) -> (f64, f64) {
        ph.stats.hole((self.rp[k] - self.psi[k]) + self.phip[k])
    }
    /// Absolute φ_n at node k.
    #[inline]
    pub fn phin_abs(&self, k: usize) -> f64 {
        self.rn[k] + self.phin[k]
    }
    #[inline]
    pub fn phip_abs(&self, k: usize) -> f64 {
        self.rp[k] + self.phip[k]
    }
    /// φ_n,b − φ_n,a without cancellation.
    #[inline]
    pub fn dphin(&self, a: usize, b: usize) -> f64 {
        (self.rn[b] - self.rn[a]) + (self.phin[b] - self.phin[a])
    }
    #[inline]
    pub fn dphip(&self, a: usize, b: usize) -> f64 {
        (self.rp[b] - self.rp[a]) + (self.phip[b] - self.phip[a])
    }
    pub fn set_phin(&mut self, k: usize, v: f64) {
        self.rn[k] = v;
        self.phin[k] = 0.0;
    }
    pub fn set_phip(&mut self, k: usize, v: f64) {
        self.rp[k] = v;
        self.phip[k] = 0.0;
    }
    /// Move the accumulated increments into the references.
    pub fn fold(&mut self) {
        for k in 0..self.psi.len() {
            self.rn[k] += self.phin[k];
            self.phin[k] = 0.0;
            self.rp[k] += self.phip[k];
            self.phip[k] = 0.0;
        }
    }
    pub fn get(&self, i: usize) -> f64 {
        match i % NV {
            0 => self.psi[i / NV],
            1 => self.phin_abs(i / NV),
            _ => self.phip_abs(i / NV),
        }
    }
    pub fn add(&mut self, i: usize, d: f64) {
        match i % NV {
            0 => self.psi[i / NV] += d,
            1 => self.phin[i / NV] += d,
            _ => self.phip[i / NV] += d,
        }
    }
}

/// Dirichlet values (normalized) per unknown; `None` = free.
#[derive(Clone, Debug)]
pub struct Bc {
    pub fixed: Vec<Option<f64>>,
}

/// Which equations to assemble. Gummel iteration uses the decoupled variants.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Block {
    Coupled,
    Poisson,
}

/// Row classification: free equation, Dirichlet, or identity (unused unknown).
#[derive(Clone, Copy, PartialEq)]
enum RowKind {
    Free,
    Fixed(f64),
    Identity,
}

fn row_kinds(mesh: &FvMesh, bc: &Bc) -> Vec<RowKind> {
    let n = mesh.n_nodes();
    let mut kinds = vec![RowKind::Free; n * NV];
    for k in 0..n {
        for v in 0..NV {
            let i = k * NV + v;
            kinds[i] = if !mesh.active[k] || (v > 0 && !mesh.semi[k]) {
                RowKind::Identity
            } else if let Some(val) = bc.fixed[i] {
                RowKind::Fixed(val)
            } else {
                RowKind::Free
            };
        }
    }
    kinds
}

/// Net recombination at a node and its derivatives w.r.t. (ψ, φ_n, φ_p).
#[inline]
pub fn recombination(ph: &Physics, n: (f64, f64), p: (f64, f64)) -> (f64, [f64; 3]) {
    let mut rt = Rate::default();
    if let Some(m) = &ph.srh {
        let r = recomb::srh(m, n.0, p.0);
        rt.r += r.r;
        rt.dr_dn += r.dr_dn;
        rt.dr_dp += r.dr_dp;
    }
    if let Some(m) = &ph.auger {
        let r = recomb::auger(m, n.0, p.0);
        rt.r += r.r;
        rt.dr_dn += r.dr_dn;
        rt.dr_dp += r.dr_dp;
    }
    let d_psi = rt.dr_dn * n.1 - rt.dr_dp * p.1;
    (rt.r, [d_psi, -rt.dr_dn * n.1, rt.dr_dp * p.1])
}

/// Electron and hole edge fluxes including field-dependent mobility.
#[inline]
pub fn edge_fluxes(
    ph: &Physics,
    st: &State,
    mesh: &FvMesh,
    e_idx: usize,
) -> (sg::EdgeFlux, sg::EdgeFlux) {
    let e = &mesh.edges[e_idx];
    let (a, b) = (e.a, e.b);
    fluxes_with(
        ph,
        st,
        mesh,
        e_idx,
        [st.n(ph, a), st.n(ph, b)],
        [st.p(ph, a), st.p(ph, b)],
    )
}

/// Densities `(value, d/dη)` at every node, computed once per assembly.
struct Carriers {
    n: Vec<(f64, f64)>,
    p: Vec<(f64, f64)>,
}

impl Carriers {
    fn new(mesh: &FvMesh, ph: &Physics, st: &State) -> Self {
        let nn = mesh.n_nodes();
        let mut n = vec![(0.0, 0.0); nn];
        let mut p = vec![(0.0, 0.0); nn];
        for k in 0..nn {
            if mesh.semi[k] {
                n[k] = st.n(ph, k);
                p[k] = st.p(ph, k);
            }
        }
        Carriers { n, p }
    }
}

#[inline]
fn fluxes_with(
    ph: &Physics,
    st: &State,
    mesh: &FvMesh,
    e_idx: usize,
    n: [(f64, f64); 2],
    p: [(f64, f64); 2],
) -> (sg::EdgeFlux, sg::EdgeFlux) {
    let e = &mesh.edges[e_idx];
    let (a, b) = (e.a, e.b);
    let [na, nb] = n;
    let [pa, pb] = p;
    // The quasi-Fermi form is exact for Boltzmann statistics (ph.boltzmann).
    let (dfn, dfp) = if ph.boltzmann {
        (Some(st.dphin(a, b)), Some(st.dphip(a, b)))
    } else {
        (None, None)
    };
    let mut fe = sg::electron(e.si_coef, st.psi[a], st.psi[b], na.0, nb.0, na.1, nb.1, dfn);
    let mut fh = sg::hole(e.si_coef, st.psi[a], st.psi[b], pa.0, pb.0, pa.1, pb.1, dfp);
    let (mun0, mup0) = (ph.mu_n_edge[e_idx], ph.mu_p_edge[e_idx]);
    match ph.vsat {
        None => {
            fe = fe.scale(mun0);
            fh = fh.scale(mup0);
        }
        Some([(kn, bn), (kp, bp)]) => {
            // Driving force: the electric field along the edge, smoothed so μ(F)
            // has no kink at F = 0 (F0 ≈ 100 V/cm). The quasi-Fermi gradient is
            // ill-posed for minority carriers (huge ∇φ where the density is
            // negligible collapses μ and leaves φ undetermined).
            let f0 = ph.vsat_f0;
            let fr = (st.psi[b] - st.psi[a]) / e.len;
            let root = (fr * fr + f0 * f0).sqrt();
            let force = root - f0;
            let dforce_dpsib = fr / root / e.len;
            for (f, mu0, k, beta) in [(&mut fe, mun0, kn, bn), (&mut fh, mup0, kp, bp)] {
                let (mu, dmu) = mobility::field_dependent(mu0, force, k, beta);
                let g = *f;
                *f = g.scale(mu);
                let dj = g.j * dmu * dforce_dpsib;
                f.d_psi_b += dj;
                f.d_psi_a -= dj;
            }
        }
    }
    (fe, fh)
}

/// Assemble the residual `res` and (optionally) the Jacobian.
///
/// Dirichlet rows read `u − u_bc`; identity rows read 0 with a unit diagonal.
pub fn assemble(
    mesh: &FvMesh,
    ph: &Physics,
    st: &State,
    bc: &Bc,
    block: Block,
    res: &mut [f64],
    mut jac: Option<&mut Triplets>,
) {
    let n = mesh.n_nodes();
    let kinds = row_kinds(mesh, bc);
    res.iter_mut().for_each(|r| *r = 0.0);
    if let Some(j) = jac.as_deref_mut() {
        j.clear();
    }
    let free = |i: usize| kinds[i] == RowKind::Free;
    let coupled = block == Block::Coupled;
    let car = Carriers::new(mesh, ph, st);
    // Column filter: in Poisson-only mode φ columns are frozen (not unknowns).
    let col_ok = |c: usize| coupled || c.is_multiple_of(NV);
    macro_rules! put {
        ($r:expr, $c:expr, $v:expr) => {
            if let Some(j) = jac.as_deref_mut() {
                let (r, c) = ($r, $c);
                if free(r) && col_ok(c) && col_ok(r) {
                    j.add(r, c, $v);
                }
            }
        };
    }

    // Edge contributions.
    for (ei, e) in mesh.edges.iter().enumerate() {
        let (a, b) = (e.a, e.b);
        let (ia, ib) = (a * NV, b * NV);
        // Poisson flux.
        let f = e.eps_coef * (st.psi[b] - st.psi[a]);
        res[ia] += f;
        res[ib] -= f;
        put!(ia, ia, -e.eps_coef);
        put!(ia, ib, e.eps_coef);
        put!(ib, ib, -e.eps_coef);
        put!(ib, ia, e.eps_coef);
        if e.si_coef <= 0.0 || !coupled {
            continue;
        }
        let (fe, fh) = fluxes_with(ph, st, mesh, ei, [car.n[a], car.n[b]], [car.p[a], car.p[b]]);
        for (flux, off) in [(fe, 1usize), (fh, 2usize)] {
            res[ia + off] += flux.j;
            res[ib + off] -= flux.j;
            for (row, sgn) in [(ia + off, 1.0), (ib + off, -1.0)] {
                put!(row, ia, sgn * flux.d_psi_a);
                put!(row, ib, sgn * flux.d_psi_b);
                put!(row, ia + off, sgn * flux.d_phi_a);
                put!(row, ib + off, sgn * flux.d_phi_b);
            }
        }
    }

    // Node contributions.
    for k in 0..n {
        let i = k * NV;
        res[i] += mesh.fixed_charge[k];
        if mesh.semi[k] && mesh.vol_si[k] > 0.0 {
            let v = mesh.vol_si[k];
            let (nn, pp) = (car.n[k], car.p[k]);
            res[i] += v * (pp.0 - nn.0 + ph.c[k]);
            // d/dψ: p' = -dp, n' = dn ; d/dφn: +dn ; d/dφp: +dp
            put!(i, i, -v * (pp.1 + nn.1));
            put!(i, i + 1, v * nn.1);
            put!(i, i + 2, v * pp.1);
            if coupled && (ph.srh.is_some() || ph.auger.is_some()) {
                let (r, dr) = recombination(ph, nn, pp);
                res[i + 1] -= v * r;
                res[i + 2] += v * r;
                for c in 0..NV {
                    put!(i + 1, i + c, -v * dr[c]);
                    put!(i + 2, i + c, v * dr[c]);
                }
            }
        }
    }

    // Dirichlet / identity rows.
    for i in 0..n * NV {
        match kinds[i] {
            RowKind::Free => {
                if !col_ok(i) {
                    res[i] = 0.0;
                    if let Some(j) = jac.as_deref_mut() {
                        j.add(i, i, 1.0);
                    }
                }
            }
            RowKind::Fixed(val) => {
                res[i] = st.get(i) - val;
                if let Some(j) = jac.as_deref_mut() {
                    j.add(i, i, 1.0);
                }
            }
            RowKind::Identity => {
                res[i] = 0.0;
                if let Some(j) = jac.as_deref_mut() {
                    j.add(i, i, 1.0);
                }
            }
        }
    }
}

/// Per-equation residual norms (max-abs, scaled by the row's natural magnitude
/// so the numbers are comparable between equations).
pub fn residual_norms(mesh: &FvMesh, ph: &Physics, st: &State, bc: &Bc) -> [f64; 3] {
    let n = mesh.n_nodes();
    let mut res = vec![0.0; n * NV];
    assemble(mesh, ph, st, bc, Block::Coupled, &mut res, None);
    let mut out = [0.0f64; 3];
    for k in 0..n {
        if !mesh.semi[k] && !mesh.active[k] {
            continue;
        }
        let nn = st.n(ph, k).0;
        let pp = st.p(ph, k).0;
        // Natural scale: charge in the box (Poisson) and carrier "flux scale".
        let vol = mesh.vol[k].max(1e-300);
        let scale = [
            vol * (nn + pp + ph.c[k].abs() + 1.0),
            vol * nn + 1e-300,
            vol * pp + 1e-300,
        ];
        for v in 0..NV {
            let r = res[k * NV + v].abs() / scale[v];
            if r.is_finite() {
                out[v] = out[v].max(r);
            }
        }
    }
    out
}
