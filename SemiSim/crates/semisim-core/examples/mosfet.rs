use semisim_core::*;
fn main() {
    let js = std::env::args().nth(1).unwrap_or(r#"{
      "device": {"type":"mosfet"},
      "sweep": {"type":"sweep","contact":"gate","start":0,"stop":2,"steps":9,"fixed":{"drain":0.1}}, "include_fields": false
    }"#.into());
    let req: SimulationRequest = serde_json::from_str(&js).unwrap();
    let t = std::time::Instant::now();
    let mut sim = Simulation::new(&req).unwrap();
    let a = sim.info().analytic.clone();
    println!(
        "nodes {}x{}={} eq it {} {:?} vth {:.3} cox {:e}",
        sim.device.mesh.nx,
        sim.device.mesh.ny,
        sim.device.mesh.n_nodes(),
        sim.equilibrium.iterations,
        t.elapsed(),
        a["vth"],
        a["cox"]
    );
    while let Some(r) = sim.next_point() {
        let c = &r.terminal_currents;
        println!("VG={:5.2} VD={:5.2} conv={} it={:3} st={} ID={:+.4e} IS={:+.4e} IB={:+.3e} sum={:.1e} {:?} {} {}", r.biases["gate"], r.biases["drain"], r.converged, r.iterations, r.bias_steps, c["drain"], c["source"], c["body"], (c["drain"]+c["source"]+c["body"])/c["drain"].abs(), t.elapsed(), r.method, r.message);
    }
}
