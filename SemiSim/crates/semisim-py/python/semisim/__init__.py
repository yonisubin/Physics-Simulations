"""SemiSim Python bindings.

>>> import semisim
>>> res = semisim.simulate({"device": {"type": "diode"},
...                         "sweep": {"type": "operating_point", "biases": {"anode": 0.5}}})
>>> res.points[0].current("anode")

Requests use the same JSON schema as the web app (see ``SimulationRequest`` in
``semisim-core/src/api.rs``).
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from . import _semisim

__all__ = ["simulate", "SimResult", "BiasPoint", "version"]


def version() -> str:
    return _semisim.version()


@dataclass
class BiasPoint:
    raw: dict
    fields: dict[str, np.ndarray] = field(default_factory=dict)

    @property
    def biases(self) -> dict[str, float]:
        return self.raw["biases"]

    @property
    def converged(self) -> bool:
        return self.raw["converged"]

    @property
    def scalars(self) -> dict[str, float]:
        return self.raw["scalars"]

    def current(self, contact: str) -> float:
        return self.raw["terminal_currents"][contact]

    def bias(self, contact: str) -> float:
        return self.raw["biases"].get(contact, 0.0)


@dataclass
class SimResult:
    info: dict
    points: list[BiasPoint]

    @property
    def x(self) -> np.ndarray:
        return np.asarray(self.info["x_um"])

    @property
    def y(self) -> np.ndarray:
        return np.asarray(self.info["y_um"])

    def grid(self, point: BiasPoint, name: str) -> np.ndarray:
        """Field reshaped to (ny, nx)."""
        return point.fields[name].reshape(self.info["ny"], self.info["nx"])

    def curve(self, contact: str, current_of: str | None = None, curve: int | None = None):
        """(bias, current) arrays for a sweep."""
        pts = [p for p in self.points if curve is None or p.raw["curve"] == curve]
        v = np.array([p.bias(contact) for p in pts])
        i = np.array([p.current(current_of or contact) for p in pts])
        return v, i


def simulate(request: dict[str, Any] | str) -> SimResult:
    """Run a request (dict or JSON string) and return all bias points."""
    js = request if isinstance(request, str) else json.dumps(request)
    out = json.loads(_semisim.simulate(js))
    pts = []
    for r in out["results"]:
        f = r.pop("fields", None) or {}
        pts.append(BiasPoint(raw=r, fields={k: np.asarray(v, dtype=float) for k, v in f.items()}))
    return SimResult(info=out["info"], points=pts)
