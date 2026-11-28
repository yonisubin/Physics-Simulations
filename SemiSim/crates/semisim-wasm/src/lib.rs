//! WebAssembly bindings. The Web Worker creates a [`WasmSimulation`] from a JSON
//! request, calls [`WasmSimulation::step`] once per bias point and streams the
//! small JSON metadata plus typed-array fields back to the UI.

use semisim_core::api::{BiasPointResult, Simulation, SimulationRequest};
use semisim_core::postprocess::Fields;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct WasmSimulation {
    sim: Simulation,
    last: Option<BiasPointResult>,
}

#[wasm_bindgen]
impl WasmSimulation {
    #[wasm_bindgen(constructor)]
    pub fn new(request_json: &str) -> Result<WasmSimulation, JsError> {
        let req: SimulationRequest = serde_json::from_str(request_json)
            .map_err(|e| JsError::new(&format!("bad request: {e}")))?;
        let sim = Simulation::new(&req).map_err(|e| JsError::new(&e))?;
        Ok(WasmSimulation { sim, last: None })
    }

    /// Static device description (mesh, regions, contacts, analytic values).
    pub fn info_json(&self) -> String {
        serde_json::to_string(self.sim.info()).unwrap_or_default()
    }

    /// Equilibrium convergence report.
    pub fn equilibrium_json(&self) -> String {
        serde_json::to_string(&self.sim.equilibrium).unwrap_or_default()
    }

    pub fn total_points(&self) -> usize {
        self.sim.total_points()
    }

    /// Solve the next bias point. Returns false when the sweep is finished.
    pub fn step(&mut self) -> bool {
        self.last = self.sim.next_point();
        self.last.is_some()
    }

    /// Last result without its fields.
    pub fn meta_json(&self) -> String {
        match &self.last {
            Some(r) => {
                let mut m = r.clone();
                m.fields = None;
                serde_json::to_string(&m).unwrap_or_default()
            }
            None => "null".into(),
        }
    }

    /// One field of the last result as a Float64Array.
    pub fn field(&self, name: &str) -> Option<Vec<f64>> {
        self.last.as_ref()?.fields.as_ref()?.get(name).cloned()
    }

    pub fn field_names() -> Vec<String> {
        Fields::NAMES.iter().map(|s| s.to_string()).collect()
    }
}

/// Library version (used by the UI footer and the "hello WASM" check).
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}
