"""FastAPI backend: scenes in, verified models and trajectories out.

Run with:  uvicorn gse.server:app --reload
The built frontend (frontend/dist) is served at /.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any, Literal, Optional

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .pipeline import Model, SceneError, build_model, list_scenes, load_scene
from .simulate import SimulationError

app = FastAPI(title="Generalized simulation engine", version="0.1.0")
_MODELS: dict[str, Model] = {}

FRONTEND = Path(__file__).resolve().parent.parent / "frontend" / "dist"


class ModelRequest(BaseModel):
    scene: dict[str, Any]


class SimRequest(BaseModel):
    id: Optional[str] = None
    scene: Optional[dict[str, Any]] = None
    params: dict[str, float] = Field(default_factory=dict)
    q0: dict[str, float] = Field(default_factory=dict)
    qd0: dict[str, float] = Field(default_factory=dict)
    duration: float = Field(10.0, gt=0, le=120)
    fps: float = Field(60.0, gt=0, le=240)
    method: Literal["auto", "DOP853", "Radau", "symplectic"] = "auto"


class DescribeRequest(BaseModel):
    text: str = Field(min_length=3, max_length=4000)
    model: Optional[str] = None
    history: list[dict[str, str]] = Field(default_factory=list)


def _get_model(req_id: Optional[str], scene: Optional[dict]) -> Model:
    if req_id and req_id in _MODELS:
        return _MODELS[req_id]
    if scene is None:
        raise HTTPException(404, "unknown model id; send the scene instead")
    return _build(scene)


def _build(scene: dict) -> Model:
    try:
        model = build_model(scene)
    except SceneError as exc:
        raise HTTPException(422, str(exc)) from exc
    _MODELS[model.id] = model
    return model


@app.get("/api/scenes")
def scenes():
    return list_scenes()


@app.get("/api/scenes/{name}")
def scene(name: str):
    try:
        return load_scene(name)
    except FileNotFoundError as exc:
        raise HTTPException(404, f"no scene named {name!r}") from exc


@app.post("/api/model")
def model(req: ModelRequest):
    return _build(req.scene).describe()


@app.post("/api/simulate")
def simulate_endpoint(req: SimRequest):
    m = _get_model(req.id, req.scene)
    try:
        traj = m.run(params=req.params, q0=req.q0, qd0=req.qd0, duration=req.duration,
                     fps=req.fps, method=req.method)
    except (SimulationError, KeyError, ValueError, ArithmeticError) as exc:
        raise HTTPException(422, f"simulation failed: {exc}") from exc
    checks = m.recheck(traj, req.params)
    return {"id": m.id, "frames": m.frames(traj),
            "checks": {k: v.to_dict() for k, v in checks.items()}}


@app.post("/api/describe")
def describe(req: DescribeRequest):
    from .llm import LLMUnavailable, describe_system

    try:
        result = describe_system(req.text, model=req.model, history=req.history)
    except LLMUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc
    if result.model is not None:
        _MODELS[result.model.id] = result.model
    return result.to_dict()


@app.post("/api/manim", response_class=PlainTextResponse)
def manim(req: SimRequest):
    from .manim_export import export_manim

    m = _get_model(req.id, req.scene)
    try:
        traj = m.run(params=req.params, q0=req.q0, qd0=req.qd0, duration=req.duration, fps=30)
    except (SimulationError, KeyError, ValueError) as exc:
        raise HTTPException(422, f"simulation failed: {exc}") from exc
    return export_manim(m, traj)


if FRONTEND.exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND / "assets"), name="assets")

    @app.get("/")
    def index():
        return FileResponse(FRONTEND / "index.html")
