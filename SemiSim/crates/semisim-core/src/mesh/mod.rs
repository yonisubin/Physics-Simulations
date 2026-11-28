//! Finite-volume meshes (FR-8, FR-11).
//!
//! Both 1D and 2D devices are stored as a generic box-method graph: every node
//! has a control volume, every mesh edge has a coupling coefficient
//! `face_area / edge_length`. The assembly code in [`crate::discretize`] works on
//! this graph only, so 1D and 2D share one implementation of Poisson and
//! Scharfetter–Gummel.
//!
//! The meshes are structured tensor-product grids (non-uniform spacing); cells
//! carry a [`Region`] (semiconductor, oxide or void).

pub mod refine;

use crate::scaling::Scaling;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Region {
    Semiconductor,
    Oxide,
    Void,
}

#[derive(Clone, Copy, Debug)]
pub struct Edge {
    pub a: usize,
    pub b: usize,
    /// Normalized edge length.
    pub len: f64,
    /// Σ (eps_r / eps_si) * face / len over the cells adjacent to the edge.
    pub eps_coef: f64,
    /// Σ face / len over the *semiconductor* cells adjacent to the edge.
    pub si_coef: f64,
    /// Unit direction (x, y) of a→b.
    pub dir: (f64, f64),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum ContactKind {
    /// Ideal ohmic contact: charge neutrality and equilibrium at the contact.
    Ohmic,
    /// Gate on an insulator: `psi = V_G - offset`, where
    /// `offset = (Phi_m - chi - Eg/2)/q` [V] (the work-function difference to the
    /// intrinsic level).
    Gate { offset_v: f64 },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Contact {
    pub name: String,
    pub kind: ContactKind,
    pub nodes: Vec<usize>,
}

#[derive(Clone, Debug)]
pub struct FvMesh {
    pub dim: u8,
    /// Grid lines in micrometres (1D: `ys_um == [0.0]`).
    pub xs_um: Vec<f64>,
    pub ys_um: Vec<f64>,
    pub nx: usize,
    pub ny: usize,
    /// Cell regions, `(ny-1) * (nx-1)` cells in 2D (row-major, j outer), `nx-1` in 1D.
    pub cells: Vec<Region>,
    /// Normalized control volume belonging to semiconductor cells.
    pub vol_si: Vec<f64>,
    /// Normalized total control volume.
    pub vol: Vec<f64>,
    /// Node touches at least one semiconductor cell (carries n, p).
    pub semi: Vec<bool>,
    /// Node touches at least one non-void cell.
    pub active: Vec<bool>,
    pub edges: Vec<Edge>,
    /// Physical donor / acceptor concentration [cm^-3] per node.
    pub nd: Vec<f64>,
    pub na: Vec<f64>,
    /// Normalized fixed interface charge per node (sheet density × face, units of C0·x0^dim-1).
    pub fixed_charge: Vec<f64>,
    pub contacts: Vec<Contact>,
}

impl FvMesh {
    pub fn n_nodes(&self) -> usize {
        self.nx * self.ny
    }

    #[inline]
    pub fn node(&self, i: usize, j: usize) -> usize {
        j * self.nx + i
    }

    pub fn node_xy_um(&self, k: usize) -> (f64, f64) {
        (self.xs_um[k % self.nx], self.ys_um[k / self.nx])
    }

    /// Normalized net doping `(N_D - N_A)/C0`.
    pub fn net_doping(&self, s: &Scaling) -> Vec<f64> {
        self.nd
            .iter()
            .zip(&self.na)
            .map(|(d, a)| (d - a) / s.c0)
            .collect()
    }

    pub fn contact(&self, name: &str) -> Option<&Contact> {
        self.contacts.iter().find(|c| c.name == name)
    }

    /// Build the box-method graph for a 1D grid.
    pub fn tensor_1d(
        xs_um: Vec<f64>,
        regions: Vec<Region>,
        eps_rel: impl Fn(Region) -> f64,
        s: &Scaling,
    ) -> Self {
        let nx = xs_um.len();
        assert!(nx >= 2 && regions.len() == nx - 1);
        let mut m = Self::empty(1, xs_um, vec![0.0], regions);
        for c in 0..nx - 1 {
            let r = m.cells[c];
            if r == Region::Void {
                continue;
            }
            let h = s.len_um(m.xs_um[c + 1] - m.xs_um[c]);
            for &k in &[c, c + 1] {
                m.vol[k] += 0.5 * h;
                m.active[k] = true;
                if r == Region::Semiconductor {
                    m.vol_si[k] += 0.5 * h;
                    m.semi[k] = true;
                }
            }
            m.edges.push(Edge {
                a: c,
                b: c + 1,
                len: h,
                eps_coef: eps_rel(r) / h,
                si_coef: if r == Region::Semiconductor {
                    1.0 / h
                } else {
                    0.0
                },
                dir: (1.0, 0.0),
            });
        }
        m
    }

    /// Build the box-method graph for a 2D tensor-product grid.
    /// `regions[j*(nx-1)+i]` is the region of the cell `[x_i,x_i+1]×[y_j,y_j+1]`.
    pub fn tensor_2d(
        xs_um: Vec<f64>,
        ys_um: Vec<f64>,
        regions: Vec<Region>,
        eps_rel: impl Fn(Region) -> f64,
        s: &Scaling,
    ) -> Self {
        let nx = xs_um.len();
        let ny = ys_um.len();
        assert!(nx >= 2 && ny >= 2 && regions.len() == (nx - 1) * (ny - 1));
        let mut m = Self::empty(2, xs_um, ys_um, regions);
        // Horizontal edges (i,j)-(i+1,j): accumulate from the cells below (j-1) and above (j).
        let mut hcoef = vec![(0.0f64, 0.0f64); (nx - 1) * ny];
        let mut vcoef = vec![(0.0f64, 0.0f64); nx * (ny - 1)];
        for j in 0..ny - 1 {
            let hy = s.len_um(m.ys_um[j + 1] - m.ys_um[j]);
            for i in 0..nx - 1 {
                let r = m.cells[j * (nx - 1) + i];
                if r == Region::Void {
                    continue;
                }
                let hx = s.len_um(m.xs_um[i + 1] - m.xs_um[i]);
                let er = eps_rel(r);
                let si = r == Region::Semiconductor;
                for &(ii, jj) in &[(i, j), (i + 1, j), (i, j + 1), (i + 1, j + 1)] {
                    let k = jj * nx + ii;
                    m.vol[k] += 0.25 * hx * hy;
                    m.active[k] = true;
                    if si {
                        m.vol_si[k] += 0.25 * hx * hy;
                        m.semi[k] = true;
                    }
                }
                // Horizontal edges at rows j and j+1, each gets half-height hy/2.
                for &jj in &[j, j + 1] {
                    let e = &mut hcoef[jj * (nx - 1) + i];
                    e.0 += er * 0.5 * hy / hx;
                    if si {
                        e.1 += 0.5 * hy / hx;
                    }
                }
                for &ii in &[i, i + 1] {
                    let e = &mut vcoef[j * nx + ii];
                    e.0 += er * 0.5 * hx / hy;
                    if si {
                        e.1 += 0.5 * hx / hy;
                    }
                }
            }
        }
        for j in 0..ny {
            for i in 0..nx - 1 {
                let (ec, sc) = hcoef[j * (nx - 1) + i];
                if ec > 0.0 {
                    m.edges.push(Edge {
                        a: j * nx + i,
                        b: j * nx + i + 1,
                        len: s.len_um(m.xs_um[i + 1] - m.xs_um[i]),
                        eps_coef: ec,
                        si_coef: sc,
                        dir: (1.0, 0.0),
                    });
                }
            }
        }
        for j in 0..ny - 1 {
            for i in 0..nx {
                let (ec, sc) = vcoef[j * nx + i];
                if ec > 0.0 {
                    m.edges.push(Edge {
                        a: j * nx + i,
                        b: (j + 1) * nx + i,
                        len: s.len_um(m.ys_um[j + 1] - m.ys_um[j]),
                        eps_coef: ec,
                        si_coef: sc,
                        dir: (0.0, 1.0),
                    });
                }
            }
        }
        m
    }

    fn empty(dim: u8, xs_um: Vec<f64>, ys_um: Vec<f64>, cells: Vec<Region>) -> Self {
        let nx = xs_um.len();
        let ny = ys_um.len();
        let n = nx * ny;
        FvMesh {
            dim,
            xs_um,
            ys_um,
            nx,
            ny,
            cells,
            vol_si: vec![0.0; n],
            vol: vec![0.0; n],
            semi: vec![false; n],
            active: vec![false; n],
            edges: Vec::new(),
            nd: vec![0.0; n],
            na: vec![0.0; n],
            fixed_charge: vec![0.0; n],
            contacts: Vec::new(),
        }
    }

    /// Cell region lookup (2D).
    pub fn cell(&self, i: usize, j: usize) -> Region {
        if self.dim == 1 {
            self.cells[i]
        } else {
            self.cells[j * (self.nx - 1) + i]
        }
    }

    /// Distribute a fixed sheet charge `sheet_cm2` [cm^-2] (positive = positive
    /// charge) on the semiconductor/oxide interface.
    pub fn add_interface_charge(&mut self, sheet_cm2: f64, s: &Scaling) {
        let q = s.sheet(sheet_cm2);
        if self.dim == 1 {
            for c in 0..self.nx.saturating_sub(2) {
                let (a, b) = (self.cells[c], self.cells[c + 1]);
                if (a == Region::Semiconductor && b == Region::Oxide)
                    || (a == Region::Oxide && b == Region::Semiconductor)
                {
                    self.fixed_charge[c + 1] += q;
                }
            }
            return;
        }
        let nx = self.nx;
        // Horizontal interfaces: grid line j between cell rows j-1 and j.
        for j in 1..self.ny - 1 {
            for i in 0..nx - 1 {
                let (a, b) = (self.cell(i, j - 1), self.cell(i, j));
                let iface = (a == Region::Semiconductor && b == Region::Oxide)
                    || (a == Region::Oxide && b == Region::Semiconductor);
                if iface {
                    let half = 0.5 * s.len_um(self.xs_um[i + 1] - self.xs_um[i]);
                    self.fixed_charge[j * nx + i] += q * half;
                    self.fixed_charge[j * nx + i + 1] += q * half;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::material::Material;

    #[test]
    fn volumes_sum_to_domain() {
        let s = Scaling::new(&Material::silicon(300.0));
        let xs = vec![0.0, 0.1, 0.3, 0.6, 1.0];
        let ys = vec![-0.01, 0.0, 0.2, 0.5];
        let nc = (xs.len() - 1) * (ys.len() - 1);
        let mut regions = vec![Region::Semiconductor; nc];
        for i in 0..xs.len() - 1 {
            regions[i] = Region::Oxide;
        }
        let m = FvMesh::tensor_2d(
            xs,
            ys,
            regions,
            |r| if r == Region::Oxide { 3.9 / 11.7 } else { 1.0 },
            &s,
        );
        let total: f64 = m.vol.iter().sum();
        let si: f64 = m.vol_si.iter().sum();
        let expect_total = s.len_um(1.0) * s.len_um(0.51);
        let expect_si = s.len_um(1.0) * s.len_um(0.5);
        assert!((total - expect_total).abs() < 1e-12 * expect_total);
        assert!((si - expect_si).abs() < 1e-12 * expect_si);
        assert_eq!(m.edges.len(), 4 * 4 + 5 * 3);
    }
}
