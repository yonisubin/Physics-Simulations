"""Waveguide Lab: a from-scratch finite-difference mode solver and beam
propagation method (BPM) for integrated optics. See BACKGROUND.md for the
physics and SPECIFICATION.md for the design.

Quick start::

    from wglab import Grid1D, Slab, solve_modes_1d, propagate, viz
    guide = Slab(width=4.0, n_core=1.46, n_clad=1.45)
    grid = Grid1D.from_spacing(-25, 25, 0.05)
    mode = solve_modes_1d(guide, grid, wavelength=1.55)[0]
    result = propagate(guide, grid, 1.55, mode.field, z_end=2000, dz=1.0)
    viz.save(viz.plot_propagation(result), "mode.png")
"""

__version__ = "1.0.0"

from pathlib import Path

from .grid import Grid1D, Grid2D  # noqa: E402
from .geometry import (BendEquivalent, Composite, DirectionalCoupler, MMI, Slab, StepFiber,  # noqa: E402
                       Uniform, YBranch)
from .modesolver import Mode, solve_modes_1d, solve_modes_2d  # noqa: E402
from .bpm import PropagationResult, gaussian_beam, propagate  # noqa: E402
from . import analysis, analytic, io, viz  # noqa: E402,F401


def output_dirs(outdir="output") -> tuple[Path, Path, Path]:
    """Create and return ``(figures, animations, data)`` folders under ``outdir``."""
    root = Path(outdir)
    dirs = tuple(root / d for d in ("figures", "animations", "data"))
    for d in dirs:
        d.mkdir(parents=True, exist_ok=True)
    return dirs


__all__ = ["Grid1D", "Grid2D", "Slab", "Composite", "DirectionalCoupler", "MMI", "YBranch", "BendEquivalent",
           "StepFiber", "Uniform", "Mode", "solve_modes_1d", "solve_modes_2d", "propagate", "PropagationResult",
           "gaussian_beam", "analysis", "analytic", "io", "viz", "output_dirs"]
