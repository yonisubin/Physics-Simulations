"""Limiting cases: small oscillations about equilibrium, stiff-spring limits and stated expectations.

A mismatch is a warning, never a failure: the stated expectation may itself be wrong.
"""
from __future__ import annotations

import numpy as np
import scipy.linalg
import sympy as sp
from scipy.optimize import root

from ..compile import CompiledModel
from ..parse import parse
from ..schema import Spring
from . import CheckResult


def _force_at_rest(model: CompiledModel, q, p, t=0.0):
    n = model.n
    return model.force(t, np.concatenate([q, np.zeros(n)]), p)


def find_equilibrium(model: CompiledModel, p: np.ndarray, guesses=None):
    """Return (q_eq, omegas_sq) for the stable equilibrium with the lowest potential, or None."""
    n = model.n
    y0 = model.initial_state()
    starts = list(guesses or []) + [y0[:n], np.zeros(n)]
    rng = np.random.default_rng(1)
    starts += [y0[:n] + rng.normal(0, 0.5, n) for _ in range(4)]
    found = []
    for s in starts:
        with np.errstate(all="ignore"):
            f0 = np.abs(_force_at_rest(model, s, p))
        if not np.all(np.isfinite(f0)):
            continue
        f_scale = max(1.0, float(np.max(f0)))
        try:
            with np.errstate(all="ignore"):
                sol = root(lambda q: _force_at_rest(model, q, p), s, method="hybr", tol=1e-12)
        except Exception:  # noqa: BLE001
            continue
        if not sol.success or not np.all(np.isfinite(sol.x)):
            continue
        if np.max(np.abs(_force_at_rest(model, sol.x, p))) > 1e-8 * f_scale:
            continue
        w2 = normal_modes(model, sol.x, p)
        if w2 is None:
            continue
        V = float(model.potential(0.0, np.concatenate([sol.x, np.zeros(n)]), p))
        stable = bool(np.all(w2 > -1e-9 * max(1.0, np.max(np.abs(w2)))))
        found.append((not stable, V, sol.x, w2))
    if not found:
        return None
    found.sort(key=lambda x: (x[0], x[1]))
    _, _, q_eq, w2 = found[0]
    return q_eq, w2


def normal_modes(model: CompiledModel, q_eq, p, t=0.0):
    n = model.n
    y = np.concatenate([q_eq, np.zeros(n)])
    M = model.mass_matrix(t, y, p)
    K = np.zeros((n, n))
    for j in range(n):
        h = 1e-6 * max(1.0, abs(q_eq[j]))
        dq = np.zeros(n)
        dq[j] = h
        K[:, j] = -(_force_at_rest(model, q_eq + dq, p, t) - _force_at_rest(model, q_eq - dq, p, t)) / (2 * h)
    K = 0.5 * (K + K.T)
    try:
        w2 = scipy.linalg.eigh(K, M, eigvals_only=True)
    except (np.linalg.LinAlgError, ValueError):
        return None
    return np.sort(w2)


def _freqs(w2):
    scale = max(1.0, float(np.max(np.abs(w2)))) if len(w2) else 1.0
    out = []
    for x in w2:
        if abs(x) < 1e-9 * scale:
            out.append(0.0)
        elif x > 0:
            out.append(float(np.sqrt(x)))
        else:
            out.append(-float(np.sqrt(-x)))  # negative = unstable growth rate
    return out


def _expectations(model: CompiledModel, p: np.ndarray, q_eq, freqs, rel_tol):
    d = model.derivation
    table = d.table
    results, warnings = [], []
    for e in d.scene.expectations:
        pv = dict(zip(model.param_names, p))
        pv.update(e.params)
        pp = model.param_vector(pv)
        try:
            expr = parse(e.expr, table, allow=set(table.params), context="expectation")
            want = float(expr.subs({table.params[k]: v for k, v in zip(model.param_names, pp)}))
        except Exception as exc:  # noqa: BLE001
            results.append({"kind": e.kind, "expr": e.expr, "note": e.note, "ok": False, "error": str(exc)})
            warnings.append(f"could not evaluate expectation {e.expr!r}: {exc}")
            continue
        if e.kind == "acceleration":
            y0 = model.initial_state()
            acc = model.accel(0.0, y0, pp)
            best = float(acc[model.coord_names.index(e.coordinate)])
            label = f"expected {e.coordinate}'' = {e.expr} = {want:.6g}"
        else:
            if e.params or q_eq is None:
                eq2 = find_equilibrium(model, pp, guesses=[q_eq] if q_eq is not None else None)
                have = _freqs(eq2[1]) if eq2 else []
            else:
                have = freqs
            best = min(have, key=lambda f: abs(f - want)) if have else None
            label = f"expected frequency {e.expr} = {want:.6g} rad/s"
        ok = best is not None and abs(best - want) <= rel_tol * max(abs(want), 1e-12)
        results.append({"kind": e.kind, "expr": e.expr, "note": e.note, "params": e.params,
                        "expected": want, "closest": best, "ok": bool(ok)})
        if not ok:
            warnings.append(label + (f" with {e.params}" if e.params else "")
                            + f" but got {best if best is None else round(best, 6)}")
    return results, warnings


def check_limits(model: CompiledModel, params: dict | None = None, rel_tol: float = 1e-3) -> CheckResult:
    d = model.derivation
    if d.driven:
        return CheckResult("limits", "skip", "L depends explicitly on time (driven system); "
                           "no static equilibrium to linearize about")
    p = model.param_vector(params)
    eq = find_equilibrium(model, p)
    if eq is None:
        results, warnings = _expectations(model, p, None, [], rel_tol)
        details = {"frequencies": [], "expectations": results, "warnings": warnings}
        summary = "no static equilibrium (the system accelerates or drifts from every state tried)"
        if results:
            summary += f"; {sum(r['ok'] for r in results)}/{len(results)} stated expectation(s) matched"
        if warnings:
            return CheckResult("limits", "warn", summary + "; " + warnings[0], details)
        return CheckResult("limits", "pass" if results else "skip", summary, details)
    q_eq, w2 = eq
    freqs = _freqs(w2)
    details = {"equilibrium": dict(zip(model.coord_names, map(float, q_eq))),
               "frequencies": freqs,
               "notes": []}
    warnings = []
    positive = [f for f in freqs if f > 0]
    if any(f < 0 for f in freqs):
        warnings.append("the lowest-energy equilibrium found is unstable")
    zero = sum(1 for f in freqs if f == 0)
    if zero:
        details["notes"].append(f"{zero} zero-frequency mode(s): free motion along a cyclic direction")

    results, w = _expectations(model, p, q_eq, freqs, rel_tol)
    warnings += w
    details["expectations"] = results

    # Automatic stiff-spring limit: slow modes must converge as k -> infinity
    stiff = []
    for pot in d.scene.potentials:
        if isinstance(pot, Spring) and pot.k in model.param_names:
            idx = model.param_names.index(pot.k)
            lists = []
            for s in (1e4, 1e6):
                pp = p.copy()
                pp[idx] *= s
                eq2 = find_equilibrium(model, pp, guesses=[q_eq])
                lists.append(np.array(sorted(abs(f) for f in _freqs(eq2[1]))) if eq2 else None)
            if lists[0] is None or lists[1] is None or len(lists[0]) != len(lists[1]):
                continue
            ratio = lists[1] / np.where(lists[0] == 0, 1, lists[0])
            slow = [(a, b) for a, b, r in zip(lists[0], lists[1], ratio) if r < 3]
            converged = all(abs(a - b) <= 1e-2 * max(abs(b), 1e-9) for a, b in slow)
            stiff.append({"spring": f"{pot.a}-{pot.b}", "k": pot.k, "slow_modes": [float(b) for _, b in slow],
                          "fast_modes": int(len(ratio) - len(slow)), "converged": bool(converged)})
            if not converged:
                warnings.append(f"slow modes do not settle as {pot.k} -> infinity")
    details["stiff_limits"] = stiff

    summary = "small-oscillation frequencies: " + (", ".join(f"{f:.4g}" for f in positive) or "none") + " rad/s"
    if results:
        okc = sum(r["ok"] for r in results)
        summary += f"; {okc}/{len(results)} stated expectation(s) matched"
    if warnings:
        details["warnings"] = warnings
        return CheckResult("limits", "warn", summary + "; " + warnings[0], details)
    return CheckResult("limits", "pass", summary, details)
