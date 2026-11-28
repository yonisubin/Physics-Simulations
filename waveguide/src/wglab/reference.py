"""Reference test structures (spec §7). Lengths in µm, λ0 = 1.55 µm."""

from __future__ import annotations

from .geometry import DirectionalCoupler, MMI, Slab, StepFiber, YBranch

WAVELENGTH = 1.55
N_CORE = 1.46
N_CLAD = 1.45

#: S1 — single-mode slab, d = 4 µm, V ≈ 1.38
S1 = Slab(4.0, N_CORE, N_CLAD)
#: S2 — multimode slab, d = 12 µm (3 TE modes)
S2 = Slab(12.0, N_CORE, N_CLAD)
#: F1 — SMF-28-like step fiber, a = 4.1 µm, NA = 0.14, V ≈ 2.33
F1 = StepFiber.from_na(4.1, 1.444, 0.14)
#: F2 — few-mode fiber, a = 7 µm (LP01, LP11, LP21, LP02)
F2 = StepFiber.from_na(7.0, 1.444, 0.14)
#: C1 — directional coupler gaps
C1_GAPS = (2.0, 3.0, 4.0)
#: M1 — 1×2 MMI width
M1_WIDTH = 20.0
#: Y1 — Y-branch half-angles (degrees)
Y1_ANGLES = (0.5, 1.0, 1.5, 2.0, 2.5, 3.0)
#: R1 — bend radii (µm) where the loss is measurable in a few-mm simulation
R1_RADII = (2000.0, 2500.0, 3000.0, 3500.0, 4000.0, 4500.0)


def coupler(gap: float, length: float = 0.0, **kw) -> DirectionalCoupler:
    """C1: two S1 guides with edge-to-edge ``gap``."""
    return DirectionalCoupler(4.0, gap, length, N_CORE, N_CLAD, **kw)


def mmi_1x2(length: float, width: float = M1_WIDTH, out_offset: float | None = None,
            access_length: float = 50.0) -> MMI:
    """M1: centre-fed 1×2 MMI with S1 access guides; outputs at ±W_e/4 by default."""
    from .analytic import mmi_effective_width

    if out_offset is None:
        out_offset = mmi_effective_width(width, N_CORE, N_CLAD, WAVELENGTH) / 4
    return MMI(width, length, 4.0, [0.0], [-out_offset, out_offset], N_CORE, N_CLAD, access_length)


def y_branch(half_angle: float, separation: float = 20.0, **kw) -> YBranch:
    """Y1: S1 guides splitting at ``half_angle`` degrees until their centres are
    ``separation`` µm apart (so every angle ends in the same output geometry)."""
    import numpy as np

    length = separation / 2 / np.tan(np.radians(half_angle))
    return YBranch(4.0, half_angle, length, N_CORE, N_CLAD, **kw)
