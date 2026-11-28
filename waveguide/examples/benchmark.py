"""Performance targets of SPECIFICATION.md §9 (single process)."""

import time
import warnings

from wglab import Grid1D, Grid2D, propagate, solve_modes_1d, solve_modes_2d
from wglab.bpm import gaussian_beam
from wglab.reference import F2, S1, S2

warnings.simplefilter("ignore", RuntimeWarning)


def timed(fn, repeat=3):
    best = float("inf")
    for _ in range(repeat):
        t = time.perf_counter()
        fn()
        best = min(best, time.perf_counter() - t)
    return best


def main():
    g1 = Grid1D.from_extent(-30, 30, 2000)
    g2 = Grid2D.from_extent(-20, 20, 200)
    gs = Grid1D.from_extent(-30, 30, 2048)
    rows = [
        ("1D mode solve, N = 2000, 4 modes", 0.5, timed(lambda: solve_modes_1d(S2, g1, 1.55, num_modes=4))),
        ("2D mode solve, 200 × 200, 4 modes", 10.0, timed(lambda: solve_modes_2d(F2, g2, 1.55, num_modes=4), 1)),
        ("1D CN-BPM, N = 2000, 10⁴ steps", 5.0,
         timed(lambda: propagate(S1, g1, 1.55, gaussian_beam(g1.x), 5000, 0.5, n_ref=1.455, sample_every=100), 1)),
        ("1D SSF-BPM, N = 2048, 10⁴ steps", 3.0,
         timed(lambda: propagate(S1, gs, 1.55, gaussian_beam(gs.x), 5000, 0.5, n_ref=1.455, method="ssf",
                                 sample_every=100), 1)),
    ]
    print(f"{'task':<38} {'target':>8} {'measured':>10}")
    for name, target, t in rows:
        print(f"{name:<38} {target:>7.1f}s {t:>9.3f}s  {'OK' if t < target else 'SLOW'}")


if __name__ == "__main__":
    main()
