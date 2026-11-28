use semisim_core::*;
fn main() {
    let req: SimulationRequest = serde_json::from_str(
        r#"{
      "device": {"type":"diode","na":1e17,"nd":1e17,"length_um":2,"junction_um":1},
      "sweep": {"type":"sweep","contact":"anode","start":-2.0,"stop":0.8,"steps":15}
    }"#,
    )
    .unwrap();
    let t = std::time::Instant::now();
    let mut sim = Simulation::new(&req).unwrap();
    println!(
        "nodes {} eq iters {} {:?}",
        sim.device.mesh.nx,
        sim.equilibrium.iterations,
        t.elapsed()
    );
    println!("vbi analytic {}", sim.info().analytic["vbi"]);
    while let Some(r) = sim.next_point() {
        let f = r.fields.as_ref().unwrap();
        println!("V={:6.3} conv={} it={} steps={} I_a={:+.4e} I_c={:+.4e} W={:.4} Emax={:.3e} dpsi={:.4} {}",
          r.biases["anode"], r.converged, r.iterations, r.bias_steps, r.terminal_currents["anode"], r.terminal_currents["cathode"],
          r.scalars.get("depletion_width_um").unwrap_or(&0.0), r.scalars["max_field"], f.psi.last().unwrap()-f.psi[0], r.message);
    }
    println!("total {:?}", t.elapsed());
}
