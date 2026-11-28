//! Python bindings: `_semisim.simulate(request_json) -> result_json`.
//! The pure-Python wrapper in `python/semisim` turns arrays into NumPy.

use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;
use semisim_core::api::{Simulation, SimulationRequest};

/// Run a full request and return `{"info": ..., "results": [...]}` as JSON.
#[pyfunction]
fn simulate(py: Python<'_>, request_json: &str) -> PyResult<String> {
    let req: SimulationRequest = serde_json::from_str(request_json)
        .map_err(|e| PyValueError::new_err(format!("bad request: {e}")))?;
    let out = py.detach(|| Simulation::run(&req));
    let (info, results) = out.map_err(PyValueError::new_err)?;
    let v = serde_json::json!({ "info": info, "results": results });
    Ok(v.to_string())
}

#[pyfunction]
fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[pymodule]
fn _semisim(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(simulate, m)?)?;
    m.add_function(wrap_pyfunction!(version, m)?)?;
    Ok(())
}
