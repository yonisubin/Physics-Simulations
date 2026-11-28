//! 2D n-channel MOSFET (FR-15).
//!
//! Coordinates: x along the channel (source at x = 0), y into the substrate
//! (y = 0 is the Si/SiO2 interface, the oxide occupies −t_ox < y < 0).
//! Source and drain contacts sit on the top silicon surface, the gate on top
//! of the oxide, the body along the bottom.

use super::moscap::{self, DopingType, GateMaterial, MosCapSpec};
use super::profile::gaussian;
use super::{base_info, eps_rel, Device, MeshSpec};
use crate::material::Material;
use crate::mesh::refine::{graded_axis, subdivide, Feature};
use crate::mesh::{Contact, ContactKind, FvMesh, Region};
use crate::model::Lifetimes;
use crate::scaling::Scaling;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct MosfetSpec {
    pub channel_length_um: f64,
    /// Device width [um], used to scale A/um to A.
    pub width_um: f64,
    pub tox_nm: f64,
    /// p-type substrate doping [cm^-3].
    pub substrate_doping: f64,
    /// Peak n+ source/drain doping [cm^-3].
    pub sd_doping: f64,
    pub junction_depth_um: f64,
    /// Length of each source/drain region outside the gate [um].
    pub sd_length_um: f64,
    /// Substrate thickness [um]; 0 = automatic.
    pub depth_um: f64,
    pub gate: GateMaterial,
    pub qf_cm2: f64,
    pub lifetimes: Lifetimes,
}

impl Default for MosfetSpec {
    fn default() -> Self {
        MosfetSpec {
            channel_length_um: 1.0,
            width_um: 1.0,
            tox_nm: 10.0,
            substrate_doping: 1e17,
            sd_doping: 1e20,
            junction_depth_um: 0.1,
            sd_length_um: 0.4,
            depth_um: 0.0,
            gate: GateMaterial::NPoly,
            qf_cm2: 0.0,
            lifetimes: Lifetimes::default(),
        }
    }
}

pub fn build(m: &MosfetSpec, mat: &Material, s: &Scaling, ms: &MeshSpec) -> Result<Device, String> {
    if !(m.channel_length_um > 0.0
        && m.tox_nm > 0.0
        && m.substrate_doping > 0.0
        && m.sd_doping > m.substrate_doping)
    {
        return Err("invalid MOSFET parameters".into());
    }
    if m.junction_depth_um <= 0.0 || m.sd_length_um <= 0.0 {
        return Err("junction depth and S/D length must be positive".into());
    }
    let dens = ms.density.max(0.1);
    let l = m.channel_length_um;
    let lsd = m.sd_length_um;
    let xj = m.junction_depth_um;
    let tox = m.tox_nm * 1e-3;
    let total = 2.0 * lsd + l;
    let (xg0, xg1) = (lsd, lsd + l);
    let xc_s = 0.5 * lsd;
    let xc_d = total - 0.5 * lsd;
    let mos = moscap::analytic(
        &MosCapSpec {
            tox_nm: m.tox_nm,
            substrate: DopingType::P,
            doping: m.substrate_doping,
            gate: m.gate,
            qf_cm2: m.qf_cm2,
            depth_um: 0.0,
        },
        mat,
    );
    let depth = if m.depth_um > 0.0 {
        m.depth_um
    } else {
        (3.0 * xj).max(3.0 * mos.wmax_um + xj).max(0.5)
    };

    // Lateral S/D profile: flat to x_edge, Gaussian tail beyond; the surface
    // metallurgical junction lands on the gate edge.
    let ratio = (m.sd_doping / m.substrate_doping).ln();
    let sigma_y = xj / ratio.sqrt();
    let sigma_x = 0.8 * sigma_y;
    let reach = sigma_x * ratio.sqrt();
    let edge_s = xg0 - reach;
    let edge_d = xg1 + reach;

    // x axis
    let hj = (0.004f64).min(l / 60.0) / dens;
    let hx_max = (l / 30.0).min(0.05) / dens;
    let feats_x = [
        Feature {
            pos: xg0,
            h_min: hj,
        },
        Feature {
            pos: xg1,
            h_min: hj,
        },
    ];
    let mut xs = graded_axis(&[0.0, xc_s, xg0, xg1, xc_d, total], &feats_x, hx_max, 1.25);
    // y axis: oxide (uniform) + silicon graded from the interface and the junction depth.
    let n_ox = ((4.0 * dens).ceil() as usize).max(3);
    let mut ys: Vec<f64> = (0..n_ox)
        .map(|i| -tox + tox * i as f64 / n_ox as f64)
        .collect();
    let hy_min = 2e-4 / dens; // 0.2 nm at the interface
    let hy_max = (depth / 25.0) / dens;
    let si = graded_axis(
        &[0.0, xj, depth],
        &[
            Feature {
                pos: 0.0,
                h_min: hy_min,
            },
            Feature {
                pos: xj,
                h_min: xj / 12.0 / dens,
            },
        ],
        hy_max,
        1.3,
    );
    ys.extend(si);
    let sub = ms.subdivide.max(1) as usize;
    xs = subdivide(&xs, sub);
    ys = subdivide(&ys, sub);
    let (nx, ny) = (xs.len(), ys.len());
    let mut regions = Vec::with_capacity((nx - 1) * (ny - 1));
    for j in 0..ny - 1 {
        let yc = 0.5 * (ys[j] + ys[j + 1]);
        for i in 0..nx - 1 {
            let xc = 0.5 * (xs[i] + xs[i + 1]);
            regions.push(if yc > 0.0 {
                Region::Semiconductor
            } else if xc > xc_s && xc < xc_d {
                Region::Oxide
            } else {
                Region::Void
            });
        }
    }
    let mut mesh = FvMesh::tensor_2d(xs, ys, regions, eps_rel(mat), s);
    for j in 0..ny {
        for i in 0..nx {
            let k = mesh.node(i, j);
            if !mesh.semi[k] {
                continue;
            }
            let (x, y) = (mesh.xs_um[i], mesh.ys_um[j]);
            let vert = gaussian(y, sigma_y, 1.0);
            let lat = gaussian(x - edge_s, sigma_x, 1.0).max(gaussian(edge_d - x, sigma_x, 1.0));
            mesh.nd[k] = m.sd_doping * vert * lat;
            mesh.na[k] = m.substrate_doping;
        }
    }
    mesh.add_interface_charge(m.qf_cm2, s);
    let j0 = mesh
        .ys_um
        .iter()
        .position(|&y| y.abs() < 1e-12)
        .ok_or("no interface grid line")?;
    let top_ox = 0usize;
    let mut source = vec![];
    let mut drain = vec![];
    let mut gate = vec![];
    for i in 0..nx {
        let x = mesh.xs_um[i];
        if x <= xc_s + 1e-12 {
            source.push(mesh.node(i, j0));
        }
        if x >= xc_d - 1e-12 {
            drain.push(mesh.node(i, j0));
        }
        if x >= xg0 - 1e-12 && x <= xg1 + 1e-12 {
            gate.push(mesh.node(i, top_ox));
        }
    }
    let body: Vec<usize> = (0..nx).map(|i| mesh.node(i, ny - 1)).collect();
    mesh.contacts = vec![
        Contact {
            name: "source".into(),
            kind: ContactKind::Ohmic,
            nodes: source,
        },
        Contact {
            name: "drain".into(),
            kind: ContactKind::Ohmic,
            nodes: drain,
        },
        Contact {
            name: "gate".into(),
            kind: ContactKind::Gate {
                offset_v: m.gate.offset_v(mat),
            },
            nodes: gate,
        },
        Contact {
            name: "body".into(),
            kind: ContactKind::Ohmic,
            nodes: body,
        },
    ];
    let mut info = base_info("mosfet", &mesh, mat);
    info.junctions = vec![xg0, xg1];
    info.current_unit = "A/um".into();
    for (k, v) in [
        ("cox", mos.cox),
        ("phi_f", mos.phi_f),
        ("vfb", mos.vfb),
        ("vth", mos.vth),
        ("wmax_um", mos.wmax_um),
        ("tox_um", tox),
        ("channel_length_um", l),
        ("width_um", m.width_um),
        ("gate_x0_um", xg0),
        ("gate_x1_um", xg1),
        ("contact_s_um", xc_s),
        ("contact_d_um", xc_d),
        ("junction_depth_um", xj),
        ("mu_n_const", mat.mu_n_const),
    ] {
        info.analytic.insert(k.into(), v);
    }
    Ok(Device {
        mesh,
        info,
        lifetimes: m.lifetimes,
        current_scale: s.j0 * s.x0 * 1e-4,
    })
}
