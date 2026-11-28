"""Matplotlib helpers shared by the validation scripts and the report (optional dependency).

One visual system for every static figure: a fixed categorical color order (never
cycled), thin 1.6 pt lines, markers as a secondary encoding so identity never relies on
color alone, recessive grid and axes, and a single y-axis per panel.
"""

from __future__ import annotations

from typing import Sequence

import numpy as np

try:  # pragma: no cover - exercised by the validation scripts
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
except ImportError:  # pragma: no cover
    plt = None

#: Categorical series colors, fixed order (validated light-mode palette).
SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"]
#: Neutral reference ink (closed-form / theory / bounds).
REFERENCE = "#191919"
MUTED = "#9c9c9c"
TEXT = "#191919"
TEXT_2 = "#666666"
GRID = "#e6e6e6"
MARKERS = ["o", "s", "^", "D", "v", "P", "X", "*"]

#: Fixed entity -> color mapping, so the same estimator/taper has one color in every figure.
ENTITY = {
    "Bartlett": SERIES[0], "Capon": SERIES[1], "MUSIC": SERIES[2], "Root-MUSIC": SERIES[3],
    "ESPRIT": SERIES[6], "ESPRIT (shift 1)": SERIES[4],
    "uniform": SERIES[0], "hamming": SERIES[1], "hann": SERIES[2], "taylor": SERIES[3],
    "chebyshev": SERIES[6],
}


def style() -> None:  # pragma: no cover
    """Apply the shared rcParams."""
    plt.rcParams.update({
        "figure.dpi": 150, "savefig.dpi": 200, "savefig.bbox": "tight",
        "font.size": 9, "axes.titlesize": 10, "axes.labelsize": 9, "legend.fontsize": 8,
        "axes.edgecolor": MUTED, "axes.linewidth": 0.6, "axes.labelcolor": TEXT,
        "axes.titlecolor": TEXT, "xtick.color": TEXT_2, "ytick.color": TEXT_2,
        "xtick.major.width": 0.6, "ytick.major.width": 0.6,
        "axes.grid": True, "grid.color": GRID, "grid.linewidth": 0.6,
        "axes.spines.top": False, "axes.spines.right": False,
        "lines.linewidth": 1.6, "lines.markersize": 4.5,
        "legend.frameon": False, "axes.prop_cycle": plt.cycler(color=SERIES),
        "font.family": "DejaVu Sans", "mathtext.fontset": "dejavusans",
    })


def color(name: str, i: int = 0) -> str:
    """Stable color for a named entity, else the i-th categorical slot."""
    return ENTITY.get(name, SERIES[i % len(SERIES)])


def figure(ncols: int = 1, nrows: int = 1, width: float = 6.4, height: float = 2.8, **kw):  # pragma: no cover
    style()
    return plt.subplots(nrows, ncols, figsize=(width, height * nrows), **kw)


def save(fig, path: str) -> None:  # pragma: no cover
    fig.savefig(path)
    fig.savefig(str(path).rsplit(".", 1)[0] + ".png")
    plt.close(fig)


def db_axis(ax, lo: float = -60, hi: float = 2, label: str = "Normalized pattern (dB)") -> None:  # pragma: no cover
    ax.set_ylim(lo, hi)
    ax.set_ylabel(label)


def label_end(ax, x: Sequence[float], y: Sequence[float], text: str, c: str, dx: float = 0, dy: float = 0) -> None:  # pragma: no cover
    """Direct label at the last point of a series (text ink, colored marker beside it)."""
    ax.annotate(text, (x[-1], y[-1]), xytext=(4 + dx, dy), textcoords="offset points",
                color=TEXT, fontsize=8, va="center")


__all__ = ["SERIES", "REFERENCE", "MUTED", "ENTITY", "MARKERS", "style", "color", "figure", "save",
           "db_axis", "label_end", "np"]
