//! 1D p-n diode (FR-13). p side on the left (anode, x = 0), n side on the right
//! (cathode, x = L).

use super::profile::{pn_junction, JunctionProfile};
use super::{base_info, eps_rel, Device, MeshSpec};
use crate::material::Material;
use crate::mesh::refine::{debye_um, graded_axis, subdivide, Feature};
use crate::mesh::{Contact, ContactKind, FvMesh, Region};
use crate::model::Lifetimes;
use crate::scaling::Scaling;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct DiodeSpec {
    pub length_um: f64,
    pub junction_um: f64,
    /// Acceptor density on the p side [cm^-3].
    pub na: f64,
    /// Donor density on the n side [cm^-3].
    pub nd: f64,
    pub profile: JunctionProfile,
    pub lifetimes: Lifetimes,
    /// Junction area [cm^2] used to convert current density into current.
    pub area_cm2: f64,
}

impl Default for DiodeSpec {
    fn default() -> Self {
        DiodeSpec {
            length_um: 2.0,
            junction_um: 1.0,
            na: 1e17,
            nd: 1e17,
            profile: JunctionProfile::Abrupt,
            lifetimes: Lifetimes::default(),
            area_cm2: 1e-4,
        }
    }
}

pub fn build(d: &DiodeSpec, mat: &Material, s: &Scaling, ms: &MeshSpec) -> Result<Device, String> {
    if !(d.length_um > 0.0 && d.junction_um > 0.0 && d.junction_um < d.length_um) {
        return Err("junction must lie strictly inside the device".into());
    }
    if !(d.na > 0.0 && d.nd > 0.0) {
        return Err("doping must be positive".into());
    }
    let dens = ms.density.max(0.1);
    let ld = debye_um(mat.eps(), mat.vt(), d.na.max(d.nd));
    let h_min = (0.25 * ld).min(d.length_um / 200.0) / dens;
    let h_max = (d.length_um / 120.0) / dens;
    let mut features = vec![Feature {
        pos: d.junction_um,
        h_min,
    }];
    if let JunctionProfile::Linear { width_um } = d.profile {
        features.push(Feature {
            pos: d.junction_um - 0.5 * width_um,
            h_min: h_min * 2.0,
        });
        features.push(Feature {
            pos: d.junction_um + 0.5 * width_um,
            h_min: h_min * 2.0,
        });
    }
    let mut xs = graded_axis(&[0.0, d.junction_um, d.length_um], &features, h_max, 1.15);
    xs = subdivide(&xs, ms.subdivide.max(1) as usize);
    let regions = vec![Region::Semiconductor; xs.len() - 1];
    let mut mesh = FvMesh::tensor_1d(xs, regions, eps_rel(mat), s);
    for k in 0..mesh.nx {
        let (nd, na) = pn_junction(d.profile, mesh.xs_um[k], d.junction_um, d.na, d.nd);
        mesh.nd[k] = nd;
        mesh.na[k] = na;
    }
    let last = mesh.nx - 1;
    mesh.contacts = vec![
        Contact {
            name: "anode".into(),
            kind: ContactKind::Ohmic,
            nodes: vec![0],
        },
        Contact {
            name: "cathode".into(),
            kind: ContactKind::Ohmic,
            nodes: vec![last],
        },
    ];
    let mut info = base_info("diode", &mesh, mat);
    info.junctions = vec![d.junction_um];
    let vt = mat.vt();
    let ni2 = mat.ni * mat.ni;
    let vbi = vt * (d.na * d.nd / ni2).ln();
    info.analytic.insert("vbi".into(), vbi);
    info.analytic.insert(
        "w0_um".into(),
        depletion_width_um(mat, d.na, d.nd, vbi, 0.0),
    );
    info.analytic.insert("area_cm2".into(), d.area_cm2);
    Ok(Device {
        mesh,
        info,
        lifetimes: d.lifetimes,
        current_scale: s.j0 * d.area_cm2,
    })
}

/// Depletion-approximation width [um] at applied voltage `v`.
pub fn depletion_width_um(mat: &Material, na: f64, nd: f64, vbi: f64, v: f64) -> f64 {
    let q = crate::constants::Q;
    (2.0 * mat.eps() * (vbi - v).max(0.0) / q * (na + nd) / (na * nd)).sqrt() * 1e4
}
