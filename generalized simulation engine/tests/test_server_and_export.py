import ast
import py_compile

import pytest
from fastapi.testclient import TestClient

from gse.manim_export import export_manim
from gse.pipeline import build_model
from gse.server import app

client = TestClient(app)


def test_list_and_get_scenes():
    r = client.get("/api/scenes")
    assert r.status_code == 200
    names = {s["name"] for s in r.json()}
    assert {"double_pendulum", "cart_spring_pendulum"} <= names
    assert client.get("/api/scenes/double_pendulum").json()["title"] == "Double pendulum"
    assert client.get("/api/scenes/nope").status_code == 404


def test_model_and_simulate(scene):
    r = client.post("/api/model", json={"scene": scene("double_pendulum")})
    assert r.status_code == 200
    info = r.json()
    assert info["ok"]
    assert set(info["checks"]) == {"units", "rank", "limits", "energy", "visual"}
    assert info["latex"]["equations"]
    r = client.post("/api/simulate", json={"id": info["id"], "params": {"m2": 2.0},
                                           "q0": {"theta1": 1.0}, "duration": 2, "fps": 30})
    assert r.status_code == 200
    data = r.json()
    frames = data["frames"]
    assert len(frames["t"]) == 61
    assert len(frames["positions"]["bob2"]) == 61 and len(frames["positions"]["bob2"][0]) == 3
    assert frames["q"]["theta1"][0] == pytest.approx(1.0)
    assert data["checks"]["energy"]["status"] == "pass"


def test_bad_scene_is_422(scene):
    s = scene("simple_pendulum")
    s["bodies"]["bob"]["pos"] = ["L*sin(theta)", "-L*cos(phi)"]
    r = client.post("/api/model", json={"scene": s})
    assert r.status_code == 422
    assert "phi" in r.json()["detail"]


def test_bad_override_is_422(scene):
    r = client.post("/api/simulate", json={"scene": scene("simple_pendulum"), "params": {"zz": 1}})
    assert r.status_code == 422


def test_manim_export_compiles(scene, tmp_path):
    for name in ("cart_spring_pendulum", "bead_on_rotating_hoop", "physical_pendulum"):
        m = build_model(scene(name))
        traj = m.run(duration=2, fps=60)
        src = export_manim(m, traj)
        ast.parse(src)
        path = tmp_path / f"{name}.py"
        path.write_text(src)
        py_compile.compile(str(path), doraise=True)
        assert "class GeneratedScene(Scene)" in src
    r = client.post("/api/manim", json={"scene": scene("simple_pendulum"), "duration": 1})
    assert r.status_code == 200 and "GeneratedScene" in r.text


def test_describe_without_credentials(monkeypatch):
    from gse import llm

    def boom(*a, **k):
        raise llm.LLMUnavailable("no key")

    monkeypatch.setattr(llm, "describe_system", boom)
    r = client.post("/api/describe", json={"text": "a pendulum"})
    assert r.status_code == 503
