import numpy as np
import pytest

from gse import Scene, compile_model, derive, simulate
from gse.simulate import SimulationError


def model_for(scene_dict):
    return compile_model(derive(Scene.model_validate(scene_dict)))


def test_small_angle_period(scene):
    cm = model_for(scene("simple_pendulum"))
    tr = simulate(cm, q0={"theta": 1e-3}, duration=2 * np.pi / np.sqrt(9.81), fps=2000)
    assert tr.q[0, -1] == pytest.approx(1e-3, rel=1e-5)


def test_energy_conserved_dop853(scene):
    cm = model_for(scene("double_pendulum"))
    tr = simulate(cm, duration=10, fps=50)
    E = cm.energy(tr.t, tr.y, tr.params)
    T = cm.kinetic(tr.t, tr.y, tr.params)
    assert np.ptp(E) / T.max() < 1e-8
    assert tr.method == "DOP853"


def test_symplectic_bounded_energy(scene):
    cm = model_for(scene("spring_pendulum"))
    tr = simulate(cm, duration=5, fps=30, method="symplectic")
    E = cm.energy(tr.t, tr.y, tr.params)
    assert np.ptp(E) / np.abs(E).max() < 1e-4
    ref = simulate(cm, duration=5, fps=30)
    assert np.max(np.abs(tr.q - ref.q)) < 1e-2


def test_stiff_fallback_to_radau(scene):
    cm = model_for(scene("spring_pendulum"))
    tr = simulate(cm, params={"k": 4e6}, duration=0.5, fps=30, budget=2000)
    assert tr.method == "Radau"
    assert "fallback" in tr.info


def test_overrides_and_errors(scene):
    cm = model_for(scene("simple_pendulum"))
    with pytest.raises(KeyError):
        simulate(cm, params={"nope": 1})
    with pytest.raises(SimulationError):
        simulate(cm, duration=-1)
    tr = simulate(cm, params={"L": 2.0}, q0={"theta": 0.1}, duration=1, fps=10)
    assert tr.q.shape == (1, 11)
