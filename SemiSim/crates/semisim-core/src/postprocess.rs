//! Terminal currents, node fields, band energies, charges and capacitance.

use crate::discretize::{bernoulli::bernoulli, edge_fluxes, recombination, State};
use crate::linalg::{LinearSolver, LinearSolverKind, Triplets};
use crate::mesh::{ContactKind, FvMesh, Region};
use crate::model::Physics;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Node fields in physical units (FR-21, FR-22). Arrays are indexed by node
/// (`j*nx + i`). Quantities that do not exist at a node (carriers in the oxide)
/// are 0; the UI masks them using the region map.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Fields {
    /// Electrostatic potential [V] (intrinsic level = −qψ, equilibrium E_F = 0).
    pub psi: Vec<f64>,
    pub phi_n: Vec<f64>,
    pub phi_p: Vec<f64>,
    /// Carrier densities [cm^-3].
    pub n: Vec<f64>,
    pub p: Vec<f64>,
    /// Band energies [eV].
    pub ec: Vec<f64>,
    pub ev: Vec<f64>,
    pub ei: Vec<f64>,
    pub efn: Vec<f64>,
    pub efp: Vec<f64>,
    /// Net charge density / q [cm^-3]: p − n + N_D − N_A.
    pub rho: Vec<f64>,
    /// Electric field components [V/cm].
    pub ex: Vec<f64>,
    pub ey: Vec<f64>,
    /// Current density components [A/cm^2].
    pub jn_x: Vec<f64>,
    pub jn_y: Vec<f64>,
    pub jp_x: Vec<f64>,
    pub jp_y: Vec<f64>,
    /// x components split into drift and diffusion [A/cm^2].
    pub jn_drift: Vec<f64>,
    pub jn_diff: Vec<f64>,
    pub jp_drift: Vec<f64>,
    pub jp_diff: Vec<f64>,
    /// Net recombination rate [cm^-3 s^-1].
    pub r: Vec<f64>,
}

impl Fields {
    /// Named access, used by the WASM / Python bindings.
    pub fn get(&self, name: &str) -> Option<&Vec<f64>> {
        Some(match name {
            "psi" => &self.psi,
            "phi_n" => &self.phi_n,
            "phi_p" => &self.phi_p,
            "n" => &self.n,
            "p" => &self.p,
            "ec" => &self.ec,
            "ev" => &self.ev,
            "ei" => &self.ei,
            "efn" => &self.efn,
            "efp" => &self.efp,
            "rho" => &self.rho,
            "ex" => &self.ex,
            "ey" => &self.ey,
            "jn_x" => &self.jn_x,
            "jn_y" => &self.jn_y,
            "jp_x" => &self.jp_x,
            "jp_y" => &self.jp_y,
            "jn_drift" => &self.jn_drift,
            "jn_diff" => &self.jn_diff,
            "jp_drift" => &self.jp_drift,
            "jp_diff" => &self.jp_diff,
            "r" => &self.r,
            _ => return None,
        })
    }
    pub const NAMES: [&'static str; 22] = [
        "psi", "phi_n", "phi_p", "n", "p", "ec", "ev", "ei", "efn", "efp", "rho", "ex", "ey",
        "jn_x", "jn_y", "jp_x", "jp_y", "jn_drift", "jn_diff", "jp_drift", "jp_diff", "r",
    ];
}

/// Current flowing *into* the device through each contact, in the device's
/// reported unit (FR-17, V-13). Recombination in the contact box cancels in the
/// total current, so the sum over contacts is zero at convergence.
pub fn terminal_currents(
    mesh: &FvMesh,
    ph: &Physics,
    st: &State,
    scale: f64,
) -> BTreeMap<String, f64> {
    let mut node_out = vec![0.0f64; mesh.n_nodes()];
    for (ei, e) in mesh.edges.iter().enumerate() {
        if e.si_coef <= 0.0 {
            continue;
        }
        let (fe, fh) = edge_fluxes(ph, st, mesh, ei);
        let j = fe.j + fh.j;
        node_out[e.a] += j;
        node_out[e.b] -= j;
    }
    mesh.contacts
        .iter()
        .map(|c| {
            let i: f64 = match c.kind {
                ContactKind::Ohmic => c.nodes.iter().map(|&k| node_out[k]).sum(),
                ContactKind::Gate { .. } => 0.0,
            };
            (c.name.clone(), i * scale)
        })
        .collect()
}

pub fn fields(mesh: &FvMesh, ph: &Physics, st: &State) -> Fields {
    let n_nodes = mesh.n_nodes();
    let s = &ph.s;
    let v0 = s.v0;
    let half_gap = 0.5 * ph.mat.eg;
    let mut f = Fields::default();
    let z = || vec![0.0; n_nodes];
    f.psi = st.psi.iter().map(|v| v * v0).collect();
    f.phi_n = (0..n_nodes).map(|k| st.phin_abs(k) * v0).collect();
    f.phi_p = (0..n_nodes).map(|k| st.phip_abs(k) * v0).collect();
    f.n = z();
    f.p = z();
    f.r = z();
    f.rho = z();
    for k in 0..n_nodes {
        if mesh.semi[k] {
            let nn = st.n(ph, k);
            let pp = st.p(ph, k);
            f.n[k] = nn.0 * s.c0;
            f.p[k] = pp.0 * s.c0;
            f.rho[k] = (pp.0 - nn.0 + ph.c[k]) * s.c0;
            f.r[k] = recombination(ph, nn, pp).0 * s.r0;
        } else {
            f.phi_n[k] = 0.0;
            f.phi_p[k] = 0.0;
        }
    }
    f.ei = f.psi.iter().map(|p| -p).collect();
    f.ec = f.ei.iter().map(|e| e + half_gap).collect();
    f.ev = f.ei.iter().map(|e| e - half_gap).collect();
    f.efn = f.phi_n.iter().map(|p| -p).collect();
    f.efp = f.phi_p.iter().map(|p| -p).collect();

    // Edge quantities averaged to nodes, per direction.
    let mut acc = vec![[0.0f64; 10]; n_nodes]; // ex, ey, jnx, jny, jpx, jpy, jn_drift, jn_diff, jp_drift, jp_diff
    let mut cnt = vec![[0u32; 2]; n_nodes]; // x edges, y edges (field)
    let mut cnt_si = vec![[0u32; 2]; n_nodes];
    for (ei, e) in mesh.edges.iter().enumerate() {
        let axis = if e.dir.0 != 0.0 { 0 } else { 1 };
        let field = -(st.psi[e.b] - st.psi[e.a]) / e.len * v0 / s.x0;
        for &k in &[e.a, e.b] {
            acc[k][axis] += field;
            cnt[k][axis] += 1;
        }
        if e.si_coef > 0.0 {
            let (fe, fh) = edge_fluxes(ph, st, mesh, ei);
            let face = e.si_coef * e.len;
            let (jn, jp) = (fe.j / face * s.j0, fh.j / face * s.j0);
            // Diffusion part: μ (x_b − x_a)/len for electrons, −μ (p_b − p_a)/len for holes.
            let mu_n = ph.mu_n_edge[ei];
            let mu_p = ph.mu_p_edge[ei];
            let dn = mu_n * (st.n(ph, e.b).0 - st.n(ph, e.a).0) / e.len * s.j0;
            let dp = -mu_p * (st.p(ph, e.b).0 - st.p(ph, e.a).0) / e.len * s.j0;
            for &k in &[e.a, e.b] {
                acc[k][2 + axis] += jn;
                acc[k][4 + axis] += jp;
                if axis == 0 {
                    acc[k][6] += jn - dn;
                    acc[k][7] += dn;
                    acc[k][8] += jp - dp;
                    acc[k][9] += dp;
                }
                cnt_si[k][axis] += 1;
            }
        }
    }
    let avg = |v: f64, c: u32| if c > 0 { v / c as f64 } else { 0.0 };
    f.ex = (0..n_nodes).map(|k| avg(acc[k][0], cnt[k][0])).collect();
    f.ey = (0..n_nodes).map(|k| avg(acc[k][1], cnt[k][1])).collect();
    f.jn_x = (0..n_nodes).map(|k| avg(acc[k][2], cnt_si[k][0])).collect();
    f.jn_y = (0..n_nodes).map(|k| avg(acc[k][3], cnt_si[k][1])).collect();
    f.jp_x = (0..n_nodes).map(|k| avg(acc[k][4], cnt_si[k][0])).collect();
    f.jp_y = (0..n_nodes).map(|k| avg(acc[k][5], cnt_si[k][1])).collect();
    f.jn_drift = (0..n_nodes).map(|k| avg(acc[k][6], cnt_si[k][0])).collect();
    f.jn_diff = (0..n_nodes).map(|k| avg(acc[k][7], cnt_si[k][0])).collect();
    f.jp_drift = (0..n_nodes).map(|k| avg(acc[k][8], cnt_si[k][0])).collect();
    f.jp_diff = (0..n_nodes).map(|k| avg(acc[k][9], cnt_si[k][0])).collect();
    f
}

/// Semiconductor charge (including interface fixed charge) per unit area [C/cm^2] (1D)
/// or per unit width [C/cm] (2D).
pub fn semiconductor_charge(mesh: &FvMesh, ph: &Physics, st: &State) -> f64 {
    let s = &ph.s;
    let mut q = 0.0;
    for k in 0..mesh.n_nodes() {
        q += mesh.fixed_charge[k];
        if mesh.semi[k] {
            q += mesh.vol_si[k] * (st.p(ph, k).0 - st.n(ph, k).0 + ph.c[k]);
        }
    }
    let geom = if mesh.dim == 1 { s.x0 } else { s.x0 * s.x0 };
    q * crate::constants::Q * s.c0 * geom
}

/// Small-signal gate capacitance [F/cm^2] of a 1D MOS structure (FR-19).
///
/// Linearized Poisson with the gate potential perturbed by one kT/q:
/// * low frequency: both carriers follow ψ (equilibrium response);
/// * high frequency (quasi-static approximation): minority carriers frozen,
///   only the majority carriers respond.
pub fn mos_capacitance(mesh: &FvMesh, ph: &Physics, st: &State, p_type: bool) -> (f64, f64) {
    let n = mesh.n_nodes();
    let s = &ph.s;
    let gate = mesh
        .contacts
        .iter()
        .find(|c| matches!(c.kind, ContactKind::Gate { .. }));
    let Some(gate) = gate else { return (0.0, 0.0) };
    let dirichlet: Vec<Option<f64>> = {
        let mut d = vec![None; n];
        for c in &mesh.contacts {
            let val = if matches!(c.kind, ContactKind::Gate { .. }) {
                1.0
            } else {
                0.0
            };
            for &k in &c.nodes {
                d[k] = Some(val);
            }
        }
        d
    };
    let mut out = [0.0; 2];
    for (mode, o) in out.iter_mut().enumerate() {
        let mut a = Triplets::new(n);
        let mut rhs = vec![0.0; n];
        let resp = |k: usize| -> f64 {
            if !mesh.semi[k] {
                return 0.0;
            }
            let (nn, pp) = (st.n(ph, k), st.p(ph, k));
            match (mode, p_type) {
                (0, _) => nn.1 + pp.1,
                (_, true) => pp.1,
                (_, false) => nn.1,
            }
        };
        for e in &mesh.edges {
            for (r, c, v) in [
                (e.a, e.a, -e.eps_coef),
                (e.a, e.b, e.eps_coef),
                (e.b, e.b, -e.eps_coef),
                (e.b, e.a, e.eps_coef),
            ] {
                if dirichlet[r].is_none() {
                    a.add(r, c, v);
                }
            }
        }
        for k in 0..n {
            if let Some(v) = dirichlet[k] {
                a.add(k, k, 1.0);
                rhs[k] = v;
            } else if !mesh.active[k] {
                a.add(k, k, 1.0);
            } else {
                a.add(k, k, -mesh.vol_si[k] * resp(k));
            }
        }
        let mut lin = LinearSolver::new(LinearSolverKind::Auto, if mesh.dim == 1 { 1 } else { 0 });
        if lin.solve(&mut a, &mut rhs).is_err() {
            return (f64::NAN, f64::NAN);
        }
        // δQ_semi = Σ V (−dp − dn)·δψ ; C = −δQ_semi / δV_G
        let dq: f64 = (0..n)
            .filter(|&k| dirichlet[k].is_none())
            .map(|k| -mesh.vol_si[k] * resp(k) * rhs[k])
            .sum();
        *o = -dq * crate::constants::Q * s.c0 * s.x0 / s.v0;
    }
    let _ = gate;
    (out[0], out[1])
}

/// Scalar summaries for the UI and validation.
pub fn scalars(
    mesh: &FvMesh,
    ph: &Physics,
    st: &State,
    f: &Fields,
    kind: &str,
) -> BTreeMap<String, f64> {
    let mut m = BTreeMap::new();
    let emax =
        f.ex.iter()
            .zip(&f.ey)
            .map(|(x, y)| x.hypot(*y))
            .fold(0.0, f64::max);
    m.insert("max_field".into(), emax);
    if mesh.dim == 1 && kind == "diode" {
        // Depletion width from the depleted charge on each side.
        let (mut xn, mut xp) = (0.0, 0.0);
        for k in 0..mesh.n_nodes() {
            let v = mesh.vol_si[k] * ph.s.x0 * 1e4;
            let nd = mesh.nd[k];
            let na = mesh.na[k];
            if nd > na {
                xn += v * ((nd - na) - f.n[k] + f.p[k]).max(0.0) / (nd - na);
            } else if na > nd {
                xp += v * ((na - nd) - f.p[k] + f.n[k]).max(0.0) / (na - nd);
            }
        }
        m.insert("xn_um".into(), xn);
        m.insert("xp_um".into(), xp);
        m.insert("depletion_width_um".into(), xn + xp);
    }
    if kind == "moscap" {
        let iface = (0..mesh.nx).find(|&k| mesh.semi[k]).unwrap_or(0);
        let bulk = mesh.nx - 1;
        m.insert("surface_potential".into(), f.psi[iface] - f.psi[bulk]);
        m.insert(
            "semiconductor_charge".into(),
            semiconductor_charge(mesh, ph, st),
        );
        m.insert("surface_n".into(), f.n[iface]);
        m.insert("surface_p".into(), f.p[iface]);
        let p_type = mesh.na[bulk] > mesh.nd[bulk];
        let (clf, chf) = mos_capacitance(mesh, ph, st, p_type);
        m.insert("c_lf".into(), clf);
        m.insert("c_hf".into(), chf);
        // Inversion charge [C/cm^2] (minority carriers).
        let mut qinv = 0.0;
        for k in 0..mesh.n_nodes() {
            if mesh.semi[k] {
                qinv += mesh.vol_si[k] * if p_type { st.n(ph, k).0 } else { st.p(ph, k).0 };
            }
        }
        m.insert(
            "inversion_charge".into(),
            qinv * crate::constants::Q * ph.s.c0 * ph.s.x0,
        );
    }
    if kind == "mosfet" {
        // Electron sheet density along the channel surface [cm^-2] at mid-channel.
        let j0 = mesh
            .ys_um
            .iter()
            .position(|&y| y.abs() < 1e-12)
            .unwrap_or(0);
        let imid = mesh.nx / 2;
        let mut sheet = 0.0;
        for j in j0..mesh.ny - 1 {
            let k = mesh.node(imid, j);
            if mesh.cell(imid.min(mesh.nx - 2), j) == Region::Semiconductor {
                sheet += f.n[k] * (mesh.ys_um[j + 1] - mesh.ys_um[j]) * 1e-4;
            }
        }
        m.insert("mid_channel_sheet_n".into(), sheet);
        let _ = bernoulli;
    }
    m
}
