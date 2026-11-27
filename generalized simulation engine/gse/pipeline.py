"""Scene -> verified Model.

build_model parses and validates a scene, derives the equations of motion,
compiles them, and runs the four checks. A Model then simulates any number
of parameter / initial-condition variations without re-deriving.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from pydantic import ValidationError

from .checks import CheckResult, blocking_failures
from .checks.energy_check import check_energy, energy_balance
from .checks.limits_check import check_limits
from .checks.rank_check import check_rank
from .checks.units_check import check_units
from .compile import CompiledModel, compile_model
from .derive import Derivation, derive, to_latex
from .parse import ExpressionError
from .schema import Scene
from .simulate import Trajectory, simulate

SCENES_DIR = Path(__file__).resolve().parent.parent / "scenes"


class SceneError(ValueError):
    """The scene is invalid (schema, expression or derivation error)."""


@dataclass
class Model:
    scene: Scene
    derivation: Derivation
    compiled: CompiledModel
    latex: dict
    checks: dict[str, CheckResult] = field(default_factory=dict)
    id: str = ""

    @property
    def ok(self) -> bool:
        return not blocking_failures(self.checks)

    def failure_message(self) -> str:
        return "; ".join(f"{r.name} check failed: {r.summary}" for r in blocking_failures(self.checks))

    def describe(self) -> dict:
        tab = self.derivation.table
        return {
            "id": self.id,
            "title": self.scene.title,
            "description": self.scene.description,
            "ndim": self.derivation.ndim,
            "parameters": [{"name": n, "value": tab.param_values[n], "dim": str(tab.param_dims[n]),
                            "unit": _unit_label(self.scene.parameters[n])} for n in tab.params],
            "coordinates": [{"name": n, "unit": c.unit, "desc": c.desc, "initial": tab.initial[n],
                             "velocity": tab.initial_velocity[n]} for n, c in self.scene.coordinates.items()],
            "points": [{"name": n, "kind": self.derivation.point_kind[n]} for n in self.compiled.point_names],
            "render": self.scene.render.model_dump(),
            "latex": self.latex,
            "checks": {k: v.to_dict() for k, v in self.checks.items()},
            "driven": self.derivation.driven,
            "dof": self.scene.dof.model_dump() if self.scene.dof else None,
            "ok": self.ok,
            "scene": self.scene.model_dump(exclude_defaults=True),
        }

    def run(self, *, params=None, q0=None, qd0=None, duration=10.0, fps=60.0,
            method="auto") -> Trajectory:
        return simulate(self.compiled, params=params, q0=q0, qd0=qd0, duration=duration,
                        fps=fps, method=method)

    def frames(self, traj: Trajectory) -> dict:
        """JSON-ready payload for the viewer and plots."""
        cm = self.compiled
        p = traj.params
        pos = cm.positions(traj.t, traj.y, p)          # (npts, 3, N)
        T = cm.kinetic(traj.t, traj.y, p)
        V = cm.potential(traj.t, traj.y, p)
        angles = cm.angles(traj.t, traj.y, p)
        out = {
            "t": traj.t.tolist(),
            "q": {n: traj.q[i].tolist() for i, n in enumerate(cm.coord_names)},
            "qd": {n: traj.qd[i].tolist() for i, n in enumerate(cm.coord_names)},
            "positions": {n: np.round(pos[i].T, 6).tolist() for i, n in enumerate(cm.point_names)},
            "angles": {n: np.asarray(angles[i]).tolist() for i, n in enumerate(self.derivation.angles)},
            "T": T.tolist(), "V": V.tolist(), "E": (T + V).tolist(),
            "work": traj.work.tolist(),
            "method": traj.method, "info": traj.info,
        }
        if any(r.has(self.derivation.table.t) for r in self.derivation.positions.values()):
            out["h"] = cm.jacobi(traj.t, traj.y, p).tolist()
        return out

    def recheck(self, traj: Trajectory, params=None) -> dict[str, CheckResult]:
        """Checks for a specific parameter set: energy on this run, limits re-linearized."""
        res = dict(self.checks)
        res["energy"] = energy_balance(self.compiled, traj)
        res["limits"] = check_limits(self.compiled, params)
        return res


def _unit_label(q) -> str:
    if isinstance(q, str):
        parts = q.strip().split(None, 1)
        return parts[1] if len(parts) > 1 else ""
    return ""


def scene_id(data: dict) -> str:
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()[:16]


_CACHE: dict[str, Model] = {}


def build_model(data: dict | Scene, *, run_checks: bool = True, use_cache: bool = True) -> Model:
    if isinstance(data, Scene):
        scene = data
        raw = scene.model_dump()
    else:
        raw = data
        try:
            scene = Scene.model_validate(data)
        except ValidationError as exc:
            raise SceneError(_format_validation(exc)) from exc
    sid = scene_id(raw)
    if use_cache and sid in _CACHE and (_CACHE[sid].checks or not run_checks):
        return _CACHE[sid]
    try:
        d = derive(scene)
    except ExpressionError as exc:
        raise SceneError(str(exc)) from exc
    cm = compile_model(d)
    model = Model(scene=scene, derivation=d, compiled=cm, latex=to_latex(d), id=sid)
    if run_checks:
        model.checks = run_all_checks(model)
    if use_cache:
        _CACHE[sid] = model
    return model


def run_all_checks(model: Model) -> dict[str, CheckResult]:
    cm = model.compiled
    res: dict[str, CheckResult] = {}
    res["units"] = check_units(model.derivation)
    res["rank"] = check_rank(cm)
    if res["rank"].status == "fail":
        res["limits"] = CheckResult("limits", "skip", "skipped: rank check failed")
        res["energy"] = CheckResult("energy", "skip", "skipped: rank check failed")
    else:
        res["limits"] = check_limits(cm)
        freqs = res["limits"].details.get("frequencies") or []
        res["energy"] = check_energy(cm, frequencies=freqs)
    res["visual"] = CheckResult("visual", "pending", "confirm the animation and snapshot match your picture")
    return res


def _format_validation(exc: ValidationError) -> str:
    msgs = []
    for err in exc.errors()[:8]:
        loc = ".".join(str(x) for x in err["loc"])
        msgs.append(f"{loc}: {err['msg']}" if loc else err["msg"])
    return "scene schema error: " + "; ".join(msgs)


def load_scene(name: str) -> dict:
    path = SCENES_DIR / f"{name}.json"
    if not path.exists():
        raise FileNotFoundError(name)
    return json.loads(path.read_text())


def list_scenes() -> list[dict]:
    out = []
    for p in sorted(SCENES_DIR.glob("*.json")):
        data = json.loads(p.read_text())
        out.append({"name": p.stem, "title": data.get("title", p.stem), "description": data.get("description", "")})
    return out
