//! End-to-end device tests through the public API, exercising every solver
//! path (Newton, Gummel, BiCGSTAB, Bank–Rose damping) and sweep type.

use semisim_core::{Simulation, SimulationRequest};

fn run(js: &str) -> Vec<semisim_core::BiasPointResult> {
    let req: SimulationRequest = serde_json::from_str(js).unwrap();
    let (_, pts) = Simulation::run(&req).unwrap();
    assert!(
        pts.iter().all(|p| p.converged),
        "{:?}",
        pts.iter().map(|p| &p.message).collect::<Vec<_>>()
    );
    pts
}

fn anode(p: &semisim_core::BiasPointResult) -> f64 {
    p.terminal_currents["anode"]
}

#[test]
fn diode_newton_and_gummel_agree() {
    let base = r#"{"device":{"type":"diode"},"sweep":{"type":"sweep","contact":"anode","start":0.0,"stop":0.5,"steps":3},
                   "include_fields":false,"solver":{"method":"METHOD"}}"#;
    let a = run(&base.replace("METHOD", "newton"));
    let b = run(&base.replace("METHOD", "gummel"));
    for (x, y) in a.iter().zip(&b).skip(1) {
        // Gummel converges linearly (to a 1e-8 kT/q update), so agreement is ~1e-4.
        assert!(
            (anode(x) / anode(y) - 1.0).abs() < 1e-3,
            "{} vs {}",
            anode(x),
            anode(y)
        );
    }
}

#[test]
fn bank_rose_damping_and_linear_graded_profile() {
    let pts = run(
        r#"{"device":{"type":"diode","profile":{"type":"linear","width_um":0.3}},
        "sweep":{"type":"sweep","contact":"anode","start":-1.0,"stop":0.6,"steps":5},"solver":{"damping":"bank_rose"}}"#,
    );
    let f = pts[0].fields.as_ref().unwrap();
    assert_eq!(f.psi.len(), f.n.len());
    assert!(anode(&pts[4]) > 0.0 && anode(&pts[0]) < 0.0);
}

#[test]
fn temperature_raises_leakage() {
    let at = |t: f64| {
        let pts = run(&format!(
            r#"{{"device":{{"type":"diode"}},"temperature_k":{t},"include_fields":false,
            "sweep":{{"type":"operating_point","biases":{{"anode":-1.0}}}}}}"#
        ));
        -anode(&pts[0])
    };
    assert!(at(350.0) > 10.0 * at(300.0));
}

#[test]
fn moscap_flat_band_and_fixed_charge_shift() {
    let vfb = |qf: f64| {
        let pts = run(&format!(
            r#"{{"device":{{"type":"mos_cap","qf_cm2":{qf},"gate":{{"type":"metal","workfunction_ev":4.6}}}},
            "include_fields":false,"sweep":{{"type":"sweep","contact":"gate","start":-2,"stop":1,"steps":61}}}}"#
        ));
        let v: Vec<f64> = pts.iter().map(|p| p.biases["gate"]).collect();
        let s: Vec<f64> = pts.iter().map(|p| p.scalars["surface_potential"]).collect();
        let k = s.iter().position(|&x| x > 0.0).unwrap();
        v[k - 1] + (0.0 - s[k - 1]) / (s[k] - s[k - 1]) * (v[k] - v[k - 1])
    };
    // ΔV_FB = −q Q_f / C_ox
    let cox = 3.9 * 8.8541878128e-14 / 10e-7;
    let expect = -1.602176634e-19 * 5e11 / cox;
    let d = vfb(5e11) - vfb(0.0);
    assert!((d / expect - 1.0).abs() < 0.03, "{d} vs {expect}");
}

#[test]
fn n_type_moscap_inverts_at_negative_gate() {
    let pts = run(
        r#"{"device":{"type":"mos_cap","substrate":"n","gate":{"type":"p_poly"}},"include_fields":false,
        "sweep":{"type":"operating_point","biases":{"gate":-2.5}}}"#,
    );
    assert!(pts[0].scalars["surface_p"] > 1e18);
}

#[test]
fn mosfet_family_bicgstab_and_continuity() {
    let pts = run(
        r#"{"device":{"type":"mosfet","channel_length_um":0.8},"mesh":{"density":0.6},"include_fields":false,
        "solver":{"linear_solver":"sparse_lu"},
        "sweep":{"type":"family","outer_contact":"gate","outer_values":[1.0,1.5],"contact":"drain","start":0,"stop":1,"steps":3}}"#,
    );
    assert_eq!(pts.len(), 6);
    assert_eq!(pts[3].curve, 1);
    for p in pts.iter().filter(|p| p.biases["drain"] > 0.0) {
        let s: f64 = p.terminal_currents.values().sum();
        assert!(s.abs() <= 1e-9 * p.terminal_currents["drain"].abs());
    }
    // Higher gate voltage, more current.
    assert!(pts[5].terminal_currents["drain"] > pts[2].terminal_currents["drain"]);
    // The iterative back-end reproduces the direct solve at one point.
    let it = run(
        r#"{"device":{"type":"mosfet","channel_length_um":0.8},"mesh":{"density":0.6},"include_fields":false,
        "solver":{"linear_solver":"bicgstab","method":"newton"},
        "sweep":{"type":"operating_point","biases":{"gate":1.0,"drain":0.5}}}"#,
    );
    assert!(
        (it[0].terminal_currents["drain"] / pts[1].terminal_currents["drain"] - 1.0).abs() < 1e-6
    );
}

#[test]
fn invalid_requests_are_rejected() {
    for js in [
        r#"{"device":{"type":"diode","junction_um":5},"sweep":{"type":"operating_point"}}"#,
        r#"{"device":{"type":"diode"},"sweep":{"type":"operating_point","biases":{"nope":1}}}"#,
        r#"{"device":{"type":"diode"},"temperature_k":5,"sweep":{"type":"operating_point"}}"#,
    ] {
        let req: SimulationRequest = serde_json::from_str(js).unwrap();
        assert!(Simulation::new(&req).is_err());
    }
}

/// NFR-8: identical inputs give bit-identical outputs on the same platform.
#[test]
fn reproducible_bit_for_bit() {
    let js = r#"{"device":{"type":"mosfet","channel_length_um":0.8},"mesh":{"density":0.6},
        "sweep":{"type":"operating_point","biases":{"gate":1.2,"drain":0.6}}}"#;
    let a = run(js);
    let b = run(js);
    let fa = a[0].fields.as_ref().unwrap();
    let fb = b[0].fields.as_ref().unwrap();
    assert!(fa
        .psi
        .iter()
        .zip(&fb.psi)
        .all(|(x, y)| x.to_bits() == y.to_bits()));
    assert!(fa
        .n
        .iter()
        .zip(&fb.n)
        .all(|(x, y)| x.to_bits() == y.to_bits()));
    assert_eq!(
        a[0].terminal_currents["drain"].to_bits(),
        b[0].terminal_currents["drain"].to_bits()
    );
}
