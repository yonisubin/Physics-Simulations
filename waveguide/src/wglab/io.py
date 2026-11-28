"""Save/load results as ``.npz`` (arrays) + sidecar ``.json`` (metadata).

Every saved dataset records geometry, grid, wavelength, solver settings and the
package version so any figure can be regenerated exactly (spec §6.8).
"""

from __future__ import annotations

import json
import platform
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from . import __version__


def _jsonable(o):
    if isinstance(o, dict):
        return {str(k): _jsonable(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_jsonable(v) for v in o]
    if isinstance(o, np.ndarray):
        return _jsonable(o.tolist())
    if isinstance(o, (np.floating,)):
        return float(o)
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, complex):
        return {"re": o.real, "im": o.imag}
    if isinstance(o, float) and not np.isfinite(o):
        return str(o)
    return o


def save(path, arrays: dict, meta: dict | None = None) -> Path:
    """Write ``path.npz`` and ``path.json``. Returns the npz path."""
    path = Path(path).with_suffix("")
    path.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(path.with_suffix(".npz"), **arrays)
    full_meta = {
        "wglab_version": __version__,
        "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "python": platform.python_version(),
        "numpy": np.__version__,
        "arrays": {k: {"shape": list(np.shape(v)), "dtype": str(np.asarray(v).dtype)} for k, v in arrays.items()},
        **(meta or {}),
    }
    with open(path.with_suffix(".json"), "w") as fh:
        json.dump(_jsonable(full_meta), fh, indent=2)
    return path.with_suffix(".npz")


def load(path) -> tuple[dict, dict]:
    """Read a dataset written by :func:`save`; returns ``(arrays, meta)``."""
    path = Path(path).with_suffix("")
    with np.load(path.with_suffix(".npz")) as z:
        arrays = {k: z[k] for k in z.files}
    meta = {}
    if path.with_suffix(".json").exists():
        with open(path.with_suffix(".json")) as fh:
            meta = json.load(fh)
    return arrays, meta


def save_propagation(path, result, extra_arrays: dict | None = None, extra_meta: dict | None = None) -> Path:
    """Save a :class:`~wglab.bpm.PropagationResult`."""
    arrays = {"z": result.z, "x": result.x, "fields": result.fields.astype(np.complex64),
              "index": result.index.astype(np.float32), "power": result.power, "final": result.final}
    if result.core is not None:
        arrays["core"] = result.core
    arrays.update(extra_arrays or {})
    return save(path, arrays, {"kind": "propagation", **result.meta, **(extra_meta or {})})


def save_modes(path, modes, extra_meta: dict | None = None) -> Path:
    """Save a list of :class:`~wglab.modesolver.Mode` sharing one grid."""
    g = modes[0].grid
    arrays = {"neff": np.array([m.neff for m in modes]),
              "fields": np.array([m.field for m in modes]), "x": g.x}
    if hasattr(g, "y"):
        arrays["y"] = g.y
    meta = {"kind": "modes", "labels": [m.label for m in modes], "wavelength": modes[0].wavelength,
            "grid": g.params(), **(extra_meta or {})}
    return save(path, arrays, meta)
