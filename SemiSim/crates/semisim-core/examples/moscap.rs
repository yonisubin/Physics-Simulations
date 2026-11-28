use semisim_core::*;
fn main() {
    let req: SimulationRequest = serde_json::from_str(r#"{
      "device": {"type":"mos_cap","tox_nm":10,"doping":1e17,"substrate":"p","gate":{"type":"n_poly"}},
      "sweep": {"type":"sweep","contact":"gate","start":-3,"stop":3,"steps":25}, "include_fields": true
    }"#).unwrap();
    let t = std::time::Instant::now();
    let mut sim = Simulation::new(&req).unwrap();
    let a = &sim.info().analytic.clone();
    println!(
        "nodes {} cox {:e} vfb {} vth {} cmin {:e}",
        sim.device.mesh.nx, a["cox"], a["vfb"], a["vth"], a["cmin"]
    );
    while let Some(r) = sim.next_point() {
        let s = &r.scalars;
        println!(
            "VG={:5.2} conv={} it={:3} st={} psis={:7.4} clf/cox={:.4} chf/cox={:.4} ns={:.3e} {}",
            r.biases["gate"],
            r.converged,
            r.iterations,
            r.bias_steps,
            s["surface_potential"],
            s["c_lf"] / a["cox"],
            s["c_hf"] / a["cox"],
            s["surface_n"],
            r.message
        );
    }
    println!("{:?}", t.elapsed());
}
