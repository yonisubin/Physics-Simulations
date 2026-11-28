//! 1D MOS capacitor (FR-14): gate | oxide (x < 0) | substrate (x > 0) | body.

use super::{base_info, eps_rel, Device, MeshSpec};
use crate::constants::Q;
use crate::material::Material;
use crate::mesh::refine::{debye_um, graded_axis, subdivide, Feature};
use crate::mesh::{Contact, ContactKind, FvMesh, Region};
use crate::model::Lifetimes;
use crate::scaling::Scaling;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum GateMaterial {
    /// Degenerate n+ polysilicon (Φ_m = χ).
    NPoly,
    /// Degenerate p+ polysilicon (Φ_m = χ + E_g).
    PPoly,
    /// Metal with the given work function [eV].
    Metal { workfunction_ev: f64 },
}

impl GateMaterial {
    /// `(Φ_m − χ − E_g/2)/q` [V]: work function relative to the intrinsic level.
    pub fn offset_v(&self, mat: &Material) -> f64 {
        match *self {
            GateMaterial::NPoly => -0.5 * mat.eg,
            GateMaterial::PPoly => 0.5 * mat.eg,
            GateMaterial::Metal { workfunction_ev } => workfunction_ev - mat.chi - 0.5 * mat.eg,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DopingType {
    P,
    N,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct MosCapSpec {
    pub tox_nm: f64,
    pub substrate: DopingType,
    /// Substrate doping magnitude [cm^-3].
    pub doping: f64,
    pub gate: GateMaterial,
    /// Fixed oxide charge at the interface [cm^-2] (positive charge).
    pub qf_cm2: f64,
    /// Substrate thickness [um]; 0 = automatic (several max depletion widths).
    pub depth_um: f64,
}

impl Default for MosCapSpec {
    fn default() -> Self {
        MosCapSpec {
            tox_nm: 10.0,
            substrate: DopingType::P,
            doping: 1e17,
            gate: GateMaterial::NPoly,
            qf_cm2: 0.0,
            depth_um: 0.0,
        }
    }
}

/// Analytic MOS quantities (depletion approximation).
pub struct MosAnalytic {
    pub cox: f64,
    pub phi_f: f64,
    pub vfb: f64,
    pub vth: f64,
    pub wmax_um: f64,
    pub cmin: f64,
}

pub fn analytic(m: &MosCapSpec, mat: &Material) -> MosAnalytic {
    let vt = mat.vt();
    let cox = mat.eps_ox() / (m.tox_nm * 1e-7);
    let phi_f = vt * (m.doping / mat.ni).ln();
    let sign = if m.substrate == DopingType::P {
        -1.0
    } else {
        1.0
    };
    // Exact neutral bulk potential.
    let psi_bulk = vt * (0.5 * sign * m.doping / mat.ni).asinh();
    let vfb = psi_bulk + m.gate.offset_v(mat) - Q * m.qf_cm2 / cox;
    let qd = (2.0 * mat.eps() * Q * m.doping * 2.0 * phi_f).sqrt();
    let vth = vfb - sign * (2.0 * phi_f + qd / cox);
    let wmax = (2.0 * mat.eps() * 2.0 * phi_f / (Q * m.doping)).sqrt();
    let cmin = 1.0 / (1.0 / cox + wmax / mat.eps());
    MosAnalytic {
        cox,
        phi_f,
        vfb,
        vth,
        wmax_um: wmax * 1e4,
        cmin,
    }
}

pub fn build(m: &MosCapSpec, mat: &Material, s: &Scaling, ms: &MeshSpec) -> Result<Device, String> {
    if !(m.tox_nm > 0.0 && m.doping > 0.0) {
        return Err("oxide thickness and doping must be positive".into());
    }
    let a = analytic(m, mat);
    let dens = ms.density.max(0.1);
    let depth = if m.depth_um > 0.0 {
        m.depth_um
    } else {
        (4.0 * a.wmax_um).max(0.3)
    };
    let tox_um = m.tox_nm * 1e-3;
    let ld = debye_um(mat.eps(), mat.vt(), m.doping);
    // Inversion/accumulation layers are ~1 nm thick: start at 0.05 nm.
    let h_min = (5e-5f64).min(0.05 * ld) / dens;
    let h_max = (depth / 80.0) / dens;
    let n_ox = ((10.0 * dens).ceil() as usize).max(4);
    let mut xs: Vec<f64> = (0..n_ox)
        .map(|i| -tox_um + tox_um * i as f64 / n_ox as f64)
        .collect();
    let si = graded_axis(&[0.0, depth], &[Feature { pos: 0.0, h_min }], h_max, 1.12);
    xs.extend(si);
    xs = subdivide(&xs, ms.subdivide.max(1) as usize);
    let regions: Vec<Region> = xs
        .windows(2)
        .map(|w| {
            if w[1] <= 1e-12 {
                Region::Oxide
            } else {
                Region::Semiconductor
            }
        })
        .collect();
    let mut mesh = FvMesh::tensor_1d(xs, regions, eps_rel(mat), s);
    for k in 0..mesh.nx {
        if mesh.semi[k] {
            match m.substrate {
                DopingType::P => mesh.na[k] = m.doping,
                DopingType::N => mesh.nd[k] = m.doping,
            }
        }
    }
    mesh.add_interface_charge(m.qf_cm2, s);
    let last = mesh.nx - 1;
    mesh.contacts = vec![
        Contact {
            name: "gate".into(),
            kind: ContactKind::Gate {
                offset_v: m.gate.offset_v(mat),
            },
            nodes: vec![0],
        },
        Contact {
            name: "body".into(),
            kind: ContactKind::Ohmic,
            nodes: vec![last],
        },
    ];
    let mut info = base_info("moscap", &mesh, mat);
    info.junctions = vec![0.0];
    for (k, v) in [
        ("cox", a.cox),
        ("phi_f", a.phi_f),
        ("vfb", a.vfb),
        ("vth", a.vth),
        ("wmax_um", a.wmax_um),
        ("cmin", a.cmin),
        ("tox_um", tox_um),
        (
            "substrate_p",
            if m.substrate == DopingType::P {
                1.0
            } else {
                0.0
            },
        ),
    ] {
        info.analytic.insert(k.into(), v);
    }
    info.current_unit = "A/cm2".into();
    Ok(Device {
        mesh,
        info,
        lifetimes: Lifetimes::default(),
        current_scale: s.j0,
    })
}
