"""Degrees of freedom: the Jacobian of all positions w.r.t. the coordinates must have full rank."""
from __future__ import annotations

import numpy as np

from ..compile import CompiledModel
from . import CheckResult


def check_rank(model: CompiledModel, samples: int = 6, seed: int = 0) -> CheckResult:
    d = model.derivation
    n = model.n
    rng = np.random.default_rng(seed)
    p = model.param_vector()
    y0 = model.initial_state()
    ranks = []
    svals = []
    for _ in range(samples):
        scale = 0.3 * np.maximum(1.0, np.abs(y0[:n]))
        q = y0[:n] + rng.normal(0, 1, n) * scale
        t = rng.uniform(0, 5)
        J = model.position_jacobian(t, q, p)
        s = np.linalg.svd(J, compute_uv=False) if J.size else np.zeros(0)
        tol = 1e-9 * (s[0] if s.size and s[0] > 0 else 1.0)
        ranks.append(int(np.sum(s > tol)))
        svals.append(s.tolist())
    generic = max(ranks) if ranks else 0
    details = {"coordinates": n, "rank": generic, "samples": ranks}
    claim = d.scene.dof
    if claim is not None:
        details["claimed"] = claim.count
        details["justification"] = claim.justification
    if generic < n:
        return CheckResult("rank", "fail",
                           f"position Jacobian has rank {generic} < {n} coordinates: "
                           f"{n - generic} coordinate(s) are redundant or do not move any body", details)
    if claim is not None and claim.count != n:
        return CheckResult("rank", "fail",
                           f"stated {claim.count} degrees of freedom but the scene uses {n} coordinates", details)
    return CheckResult("rank", "pass", f"{n} coordinate(s), Jacobian has full rank {generic}"
                       + (f"; matches stated DOF ({claim.justification})" if claim else ""), details)
