"""The interactive page: live in-browser simulations plus links to the figures.

Everything is inlined into one ``index.html`` (no external scripts or fonts):
``web/page.html`` is the template, ``web/engine.js`` the physics (a JavaScript
port of the mode solver and Crank–Nicolson BPM) and ``web/ui.js`` the panels.
"""

from __future__ import annotations

import base64
import json
from pathlib import Path

import numpy as np

from . import __version__
from .io import load


def _b64_u8(a: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(a, dtype=np.uint8).tobytes()).decode()


def _quant(a: np.ndarray, log_floor: float | None = None) -> np.ndarray:
    a = np.asarray(a, float)
    a = a / a.max() if a.max() > 0 else a
    if log_floor is not None:
        a = (np.log10(np.clip(a, log_floor, 1)) - np.log10(log_floor)) / -np.log10(log_floor)
    return np.round(np.clip(a, 0, 1) * 255).astype(np.uint8)


def _lut(name="inferno") -> list[int]:
    import matplotlib

    cm = matplotlib.colormaps[name]
    return [int(round(255 * c)) for i in range(256) for c in cm(i / 255)[:3]]


def _collect(data_dir: Path) -> dict:
    d: dict = {}
    f = data_dir / "04_coupler_gallery.npz"
    if f.exists():
        a, _ = load(f)
        maps = a["maps"]
        d["coupler"] = {
            "gaps": a["gaps"].tolist(), "nz": int(maps.shape[1]), "nx": int(maps.shape[2]),
            "maps": [_b64_u8(_quant(m)) for m in maps], "P2": np.round(a["P2"], 4).tolist(),
            "lc": np.round(a["lc"], 2).tolist(), "xmin": float(a["x"][0]), "xmax": float(a["x"][-1]),
        }
    f = data_dir / "05_mmi_gallery.npz"
    if f.exists():
        a, m = load(f)
        d["mmi"] = {"map": _b64_u8(_quant(a["map"])), "nz": int(a["map"].shape[0]), "nx": int(a["map"].shape[1]),
                    "z": np.round(a["z"], 2).tolist(), "eta1": np.round(a["eta1"], 4).tolist(),
                    "eta2": np.round(a["eta2"], 4).tolist(), "xmin": float(a["x"][0]), "xmax": float(a["x"][-1]),
                    **{k: m[k] for k in ("L_pred", "L_mpa", "L_bpm", "width")}}
    f = data_dir / "07_bend_gallery.npz"
    if f.exists():
        a, m = load(f)
        maps = a["maps"]
        d["bend"] = {"radii": a["radii"].tolist(), "loss": a["loss_db_per_mm"].tolist(),
                     "maps": [_b64_u8(_quant(mp, log_floor=1e-5)) for mp in maps], "nz": int(maps.shape[1]),
                     "nx": int(maps.shape[2]), "zmax": float(a["z"][-1]), "xmin": float(a["x"][0]),
                     "xmax": float(a["x"][-1])}
    f = data_dir / "02_f2_modes.npz"
    if f.exists():
        a, m = load(f)
        fl = a["fields"][:, ::2, ::2]
        lim = 2.2 * m["radius"]
        x = a["x"][::2]
        sel = np.abs(x) <= lim
        fl = fl[:, sel][:, :, sel]
        modes = []
        for k, fld in enumerate(fl):
            v = np.abs(fld).max()
            modes.append({"label": m["labels"][k], "neff": float(a["neff"][k]),
                          "data": _b64_u8(np.round((fld / v * 0.5 + 0.5) * 255))})
        d["fiber"] = {"n": int(fl.shape[1]), "modes": modes, "radius": m["radius"], "lim": float(x[sel][-1])}
    return d


WEB = Path(__file__).parent / "web"


def build(outdir="output", standalone: bool = False, path=None) -> Path:
    """Write the interactive page and return its path.

    The page runs its simulations live in the browser (``web/engine.js``), so it
    works without any saved data. Saved fibre modes (from ``python -m wglab
    demo``) are embedded if present. Unless ``standalone``, the page also links
    to the figures and animations in ``outdir``.
    """
    out = Path(outdir)
    data = _collect(out / "data") if (out / "data").exists() else {}
    page_data = {"lut": _lut("inferno"), "lut_div": _lut("RdBu_r")}
    if "fiber" in data:
        page_data["fiber"] = data["fiber"]
    figs = anims = []
    if not standalone:
        figs = sorted(p.name for p in (out / "figures").glob("*.png")) if (out / "figures").exists() else []
        anims = sorted(p.name for p in (out / "animations").glob("*.gif")) if (out / "animations").exists() else []
    html = (WEB / "page.html").read_text(encoding="utf-8")
    for key, val in (("__ENGINE__", (WEB / "engine.js").read_text(encoding="utf-8")),
                     ("__UI__", (WEB / "ui.js").read_text(encoding="utf-8")),
                     ("__DATA__", json.dumps(page_data)), ("__FIGS__", json.dumps(figs)),
                     ("__ANIMS__", json.dumps(anims)), ("__VERSION__", __version__)):
        html = html.replace(key, val)
    path = Path(path) if path else out / "gallery" / "index.html"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(html, encoding="utf-8")
    return path
