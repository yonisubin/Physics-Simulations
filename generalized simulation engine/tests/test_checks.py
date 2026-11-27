"""Each check is tested by feeding it deliberately broken scenes."""
import numpy as np
import pytest

from gse.checks.energy_check import check_energy
from gse.pipeline import SceneError, build_model, list_scenes, load_scene


@pytest.mark.parametrize("name", [s["name"] for s in list_scenes()])
def test_reference_scenes_pass(name):
    m = build_model(load_scene(name), use_cache=False)
    assert m.ok, m.failure_message()
    assert m.checks["units"].status == "pass"
    assert m.checks["rank"].status == "pass"
    assert m.checks["energy"].status == "pass"
    assert m.checks["limits"].status in ("pass", "skip")
    assert m.checks["visual"].status == "pending"


# --- units -------------------------------------------------------------------
def test_units_angle_used_as_length(scene):
    s = scene("simple_pendulum")
    s["bodies"]["bob"]["pos"] = ["sin(theta)", "-L*cos(theta)"]   # forgot the L
    m = build_model(s, use_cache=False)
    assert m.checks["units"].status == "fail"
    assert "position of bob [x]" in m.checks["units"].summary
    assert not m.ok


def test_units_wrong_spring_constant(scene):
    s = scene("spring_pendulum")
    s["parameters"]["k"] = "40 N"
    m = build_model(s, use_cache=False)
    assert m.checks["units"].status == "fail"
    assert "k" in m.checks["units"].summary


def test_units_mass_as_length(scene):
    s = scene("simple_pendulum")
    s["bodies"]["bob"]["mass"] = "L"
    m = build_model(s, use_cache=False)
    assert m.checks["units"].status == "fail"


def test_units_trig_of_length(scene):
    s = scene("simple_pendulum")
    s["bodies"]["bob"]["pos"] = ["L*sin(L)", "-L*cos(theta)"]
    m = build_model(s, use_cache=False)
    assert m.checks["units"].status == "fail"
    assert "sin" in m.checks["units"].summary


# --- rank / degrees of freedom ----------------------------------------------
def test_rank_redundant_coordinate(scene):
    s = scene("simple_pendulum")
    s["coordinates"]["phi"] = {"unit": "rad", "desc": "redundant"}
    s["bodies"]["bob"]["pos"] = ["L*sin(theta + phi)", "-L*cos(theta + phi)"]
    s["dof"] = None
    m = build_model(s, use_cache=False)
    assert m.checks["rank"].status == "fail"
    assert m.checks["rank"].details["rank"] == 1
    assert m.checks["energy"].status == "skip"
    assert not m.ok


def test_rank_unused_coordinate(scene):
    s = scene("simple_pendulum")
    s["coordinates"]["x"] = {"unit": "m", "desc": "does nothing"}
    s["dof"] = None
    m = build_model(s, use_cache=False)
    assert m.checks["rank"].status == "fail"
    assert "redundant" in m.checks["rank"].summary


def test_rank_dof_claim_mismatch(scene):
    s = scene("double_pendulum")
    s["dof"] = {"count": 3, "justification": "wrong"}
    m = build_model(s, use_cache=False)
    assert m.checks["rank"].status == "fail"
    assert "stated 3" in m.checks["rank"].summary


# --- energy ------------------------------------------------------------------
def test_energy_catches_engine_bug(scene):
    """Break the equations of motion after compilation; the independent energy check must fail."""
    m = build_model(scene("double_pendulum"), run_checks=False, use_cache=False)
    cm = m.compiled
    good = cm.accel

    def broken(t, y, p):
        a = good(t, y, p)
        a[1] *= 1.02          # a 2% error in one acceleration
        return a

    cm.accel = broken
    res = check_energy(cm, duration=5)
    assert res.status == "fail"


def test_energy_catches_sign_error_in_force(scene):
    m = build_model(scene("spring_pendulum"), run_checks=False, use_cache=False)
    cm = m.compiled
    good = cm.accel
    cm.accel = lambda t, y, p: good(t, y, p) * np.array([1.0, -1.0])
    assert check_energy(cm, duration=5).status == "fail"


def test_energy_balance_driven(scene):
    m = build_model(scene("oscillating_pivot"), use_cache=False)
    e = m.checks["energy"]
    assert e.status == "pass"
    assert e.details["quantity"].startswith("Jacobi")
    assert e.details["work_included"]


def test_energy_balance_dissipative(scene):
    m = build_model(scene("damped_oscillator"), use_cache=False)
    assert m.checks["energy"].details["work_included"]
    assert m.checks["energy"].status == "pass"


# --- limiting cases -------------------------------------------------------------
def test_limits_flags_upside_down_gravity(scene):
    s = scene("simple_pendulum")
    s["potentials"][0]["direction"] = [0, 1]    # gravity points up: consistent but wrong system
    m = build_model(s, use_cache=False)
    assert m.checks["units"].status == "pass"
    assert m.checks["energy"].status == "pass"     # still conserves energy...
    assert m.checks["limits"].status == "warn"     # ...but the stated frequency is wrong
    assert m.ok                                    # a limits mismatch is only a warning


def test_limits_stiff_spring_limit(scene):
    s = scene("spring_pendulum")
    s["expectations"] = [{"expr": "sqrt(g/L0)", "params": {"k": 1e9},
                          "note": "as k -> infinity this is a simple pendulum of length L0"}]
    m = build_model(s, use_cache=False)
    lim = m.checks["limits"]
    assert lim.status == "pass", lim.summary
    assert lim.details["stiff_limits"][0]["converged"]


def test_limits_wrong_expectation_is_warning(scene):
    s = scene("physical_pendulum")
    s["expectations"] = [{"expr": "sqrt(g/l)", "note": "treating the rod as a point mass (wrong)"}]
    m = build_model(s, use_cache=False)
    assert m.checks["limits"].status == "warn"
    assert m.ok


def test_scene_errors_are_reported(scene):
    s = scene("simple_pendulum")
    s["bodies"]["bob"]["pos"] = ["L*sin(theta)", "-L*cos(thta)"]
    with pytest.raises(SceneError, match="unknown symbol 'thta'"):
        build_model(s, use_cache=False)
    s = scene("simple_pendulum")
    del s["coordinates"]
    with pytest.raises(SceneError, match="coordinates"):
        build_model(s, use_cache=False)
