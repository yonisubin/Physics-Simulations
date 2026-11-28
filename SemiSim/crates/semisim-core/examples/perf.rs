//! Performance benchmarks for NFR-1 … NFR-3.
//!
//! `cargo run --release -p semisim-core --example perf` prints timings as JSON.
//! `--check bench/baseline.json` fails (exit 1) if a metric exceeds its NFR
//! target, or regresses by more than 20 % against the recorded baseline when
//! `SEMISIM_PERF_STRICT=1` (baselines are machine-specific, so CI runners only
//! enforce the absolute targets by default).

use semisim_core::{Simulation, SimulationRequest};
use std::collections::BTreeMap;
use std::time::Instant;

fn time_ms(js: &str, reps: usize) -> (f64, usize) {
    let req: SimulationRequest = serde_json::from_str(js).unwrap();
    let mut best = f64::INFINITY;
    let mut nodes = 0;
    for _ in 0..reps {
        let t = Instant::now();
        let mut sim = Simulation::new(&req).expect("setup");
        nodes = sim.device.mesh.n_nodes();
        while let Some(r) = sim.next_point() {
            assert!(
                r.converged,
                "benchmark point did not converge: {}",
                r.message
            );
        }
        best = best.min(t.elapsed().as_secs_f64() * 1e3);
    }
    (best, nodes)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mut m: BTreeMap<String, f64> = BTreeMap::new();
    let mut targets: BTreeMap<String, f64> = BTreeMap::new();

    // NFR-1: 1D operating point, ~1000 nodes (equilibrium + forward bias).
    let (t, n) = time_ms(
        r#"{"device":{"type":"diode"},"mesh":{"subdivide":7},
            "sweep":{"type":"operating_point","biases":{"anode":0.6}}}"#,
        5,
    );
    m.insert("nfr1_1d_operating_point_ms".into(), t);
    m.insert("nfr1_nodes".into(), n as f64);
    targets.insert("nfr1_1d_operating_point_ms".into(), 20.0);

    // NFR-2: 50-point diode sweep with fields.
    let (t, _) = time_ms(
        r#"{"device":{"type":"diode"},
            "sweep":{"type":"sweep","contact":"anode","start":-1.0,"stop":0.8,"steps":50}}"#,
        5,
    );
    m.insert("nfr2_1d_sweep50_ms".into(), t);
    targets.insert("nfr2_1d_sweep50_ms".into(), 1000.0);

    // NFR-3: 2D MOSFET operating point (equilibrium + V_GS = 1.5 V, V_DS = 0.5 V).
    if !args.iter().any(|a| a == "--skip-2d") {
        let (t, n) = time_ms(
            r#"{"device":{"type":"mosfet"},
                "sweep":{"type":"operating_point","biases":{"gate":1.5,"drain":0.5}}}"#,
            1,
        );
        m.insert("nfr3_2d_operating_point_ms".into(), t);
        m.insert("nfr3_nodes".into(), n as f64);
        targets.insert("nfr3_2d_operating_point_ms".into(), 2000.0);
    }

    println!("{}", serde_json::to_string_pretty(&m).unwrap());

    if let Some(i) = args.iter().position(|a| a == "--check") {
        let strict = std::env::var("SEMISIM_PERF_STRICT")
            .map(|v| v == "1")
            .unwrap_or(false);
        let baseline: BTreeMap<String, f64> = args
            .get(i + 1)
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let mut fail = false;
        for (k, target) in &targets {
            let v = m[k];
            if v > *target {
                eprintln!("FAIL {k}: {v:.1} ms exceeds target {target} ms");
                fail = true;
            }
            if let Some(b) = baseline.get(k) {
                let ratio = v / b;
                if ratio > 1.2 {
                    eprintln!(
                        "{} {k}: {v:.1} ms is {:.0}% slower than baseline {b:.1} ms",
                        if strict { "FAIL" } else { "WARN" },
                        (ratio - 1.0) * 100.0
                    );
                    fail |= strict;
                }
            }
        }
        if fail {
            std::process::exit(1);
        }
        eprintln!("performance check passed");
    }
}
