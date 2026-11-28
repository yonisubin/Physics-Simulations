"""Shared helpers for the validation suite: running the simulator, recording
results for the report, and saving figures."""
from __future__ import annotations

import math
import os
from dataclasses import dataclass, field

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import semisim  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
REPORT_DIR = os.path.join(HERE, "report")
FIG_DIR = os.path.join(REPORT_DIR, "figures")
os.makedirs(FIG_DIR, exist_ok=True)

Q = 1.602176634e-19
EPS0 = 8.8541878128e-14
EPS_SI = 11.7 * EPS0
VT = 8.617333262e-5 * 300.0
NI = 1.0e10
LN10 = math.log(10.0)


@dataclass
class Record:
    vid: str
    title: str
    reference: str
    measured: str
    expected: str
    error: str
    tolerance: str
    passed: bool
    figure: str | None = None
    notes: str = ""


RESULTS: list[Record] = []


def record(**kw) -> Record:
    r = Record(**kw)
    RESULTS.append(r)
    return r


def run(request: dict) -> semisim.SimResult:
    res = semisim.simulate(request)
    bad = [p for p in res.points if not p.converged]
    assert not bad, f"{len(bad)} bias points did not converge: {bad[0].raw['message']}"
    return res


def savefig(fig, name: str) -> str:
    path = os.path.join(FIG_DIR, name)
    fig.savefig(path, dpi=130, bbox_inches="tight")
    plt.close(fig)
    return f"figures/{name}"


def style():
    plt.rcParams.update({
        "figure.figsize": (6.4, 3.8),
        "axes.grid": True,
        "grid.alpha": 0.3,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "font.size": 10,
    })


style()

ELECTRON = "#2563eb"
HOLE = "#ea580c"
THEORY = "#db2777"
NEUTRAL = "#475569"


def pct(a: float, b: float) -> float:
    return (a / b - 1.0) * 100.0


def ideality(v: np.ndarray, i: np.ndarray) -> np.ndarray:
    """Local ideality factor n = (dV/d ln I) / V_T between consecutive points."""
    return np.diff(v) / (VT * np.diff(np.log(np.abs(i))))
