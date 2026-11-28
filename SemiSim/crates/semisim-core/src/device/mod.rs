//! Parameterized device templates (FR-13 … FR-15).

pub mod diode;
pub mod moscap;
pub mod mosfet;
pub mod profile;

use crate::material::Material;
use crate::mesh::{ContactKind, FvMesh, Region};
use crate::model::Lifetimes;
use crate::scaling::Scaling;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub use diode::DiodeSpec;
pub use moscap::{GateMaterial, MosCapSpec};
pub use mosfet::MosfetSpec;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DeviceSpec {
    Diode(DiodeSpec),
    MosCap(MosCapSpec),
    Mosfet(MosfetSpec),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct MeshSpec {
    /// Node-density multiplier (2 ≈ half the spacing everywhere).
    pub density: f64,
    /// Uniformly split every interval into this many pieces (exact nesting, used by V-12).
    pub subdivide: u32,
}

impl Default for MeshSpec {
    fn default() -> Self {
        MeshSpec {
            density: 1.0,
            subdivide: 1,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ContactInfo {
    pub name: String,
    /// "ohmic" or "gate".
    pub kind: String,
    pub nodes: Vec<usize>,
}

/// Static description of a built device, sent once to the UI.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DeviceInfo {
    pub kind: String,
    pub dim: u8,
    pub nx: usize,
    pub ny: usize,
    /// Grid lines [um].
    pub x_um: Vec<f64>,
    pub y_um: Vec<f64>,
    /// Cell regions: 0 semiconductor, 1 oxide, 2 void.
    pub regions: Vec<u8>,
    pub contacts: Vec<ContactInfo>,
    /// Net doping N_D − N_A per node [cm^-3].
    pub net_doping: Vec<f64>,
    /// Metallurgical junction positions [um] (1D) for annotations.
    pub junctions: Vec<f64>,
    /// Analytic reference quantities (V_bi, C_ox, V_FB, V_th, …).
    pub analytic: BTreeMap<String, f64>,
    /// Unit of terminal currents ("A" for 1D with area, "A/um" for 2D).
    pub current_unit: String,
    pub band_gap: f64,
    pub vt: f64,
    pub ni: f64,
}

/// A device ready to simulate.
pub struct Device {
    pub mesh: FvMesh,
    pub info: DeviceInfo,
    pub lifetimes: Lifetimes,
    /// Multiplier from normalized contact current to the reported unit.
    pub current_scale: f64,
}

impl Device {
    pub fn build(
        spec: &DeviceSpec,
        mat: &Material,
        s: &Scaling,
        mesh: &MeshSpec,
    ) -> Result<Device, String> {
        let d = match spec {
            DeviceSpec::Diode(d) => diode::build(d, mat, s, mesh)?,
            DeviceSpec::MosCap(m) => moscap::build(m, mat, s, mesh)?,
            DeviceSpec::Mosfet(m) => mosfet::build(m, mat, s, mesh)?,
        };
        Ok(d)
    }
}

/// Fill the common parts of [`DeviceInfo`] from a mesh.
pub(crate) fn base_info(kind: &str, mesh: &FvMesh, mat: &Material) -> DeviceInfo {
    DeviceInfo {
        kind: kind.into(),
        dim: mesh.dim,
        nx: mesh.nx,
        ny: mesh.ny,
        x_um: mesh.xs_um.clone(),
        y_um: mesh.ys_um.clone(),
        regions: mesh
            .cells
            .iter()
            .map(|r| match r {
                Region::Semiconductor => 0,
                Region::Oxide => 1,
                Region::Void => 2,
            })
            .collect(),
        contacts: mesh
            .contacts
            .iter()
            .map(|c| ContactInfo {
                name: c.name.clone(),
                kind: match c.kind {
                    ContactKind::Ohmic => "ohmic".into(),
                    ContactKind::Gate { .. } => "gate".into(),
                },
                nodes: c.nodes.clone(),
            })
            .collect(),
        net_doping: mesh.nd.iter().zip(&mesh.na).map(|(d, a)| d - a).collect(),
        junctions: Vec::new(),
        analytic: BTreeMap::new(),
        current_unit: "A".into(),
        band_gap: mat.eg,
        vt: mat.vt(),
        ni: mat.ni,
    }
}

/// Relative permittivity (normalized to the semiconductor) per region.
pub(crate) fn eps_rel(mat: &Material) -> impl Fn(Region) -> f64 {
    let ox = mat.eps_ox_r / mat.eps_r;
    move |r| match r {
        Region::Semiconductor => 1.0,
        Region::Oxide => ox,
        Region::Void => 0.0,
    }
}
