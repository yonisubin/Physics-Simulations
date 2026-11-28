"""ArrayLab web glue: one function per worker command, each returning plain JSON-able data.

Runs inside Pyodide (and under CPython for testing). The worker calls
``dispatch(cmd, params_json)`` and receives a JSON string back.
"""

from __future__ import annotations

import json
import math
from functools import lru_cache

import numpy as np

import arraylab as al
from arraylab import adaptive, beamform as bf, doa, elements, impairments as imp, sim, taper
from arraylab.pattern import to_db, uv_pattern, uv_to_angles

FLOOR_DB = -80.0
CUT_POINTS = 1801      # rectangular cut over -90..90 deg (0.1 deg)
POLAR_POINTS = 721     # polar cut over -180..180 deg (0.5 deg)
UV_TARGET = 129        # visible-space samples per axis in the uv heatmap


# ----------------------------------------------------------------------------- helpers
def _r(x, nd=2):
    """Round an array to a JSON-able list, NaN/inf -> None."""
    a = np.round(np.asarray(x, float), nd)
    out = a.tolist()
    if not np.all(np.isfinite(a)):
        def fix(v):
            if isinstance(v, list):
                return [fix(t) for t in v]
            return v if (v is not None and math.isfinite(v)) else None
        out = fix(out)
    return out


def _f(x, nd=3):
    if x is None:
        return None
    x = float(x)
    return round(x, nd) if math.isfinite(x) else None


def _element(p):
    kind = p.get("element", "isotropic")
    if kind == "short_dipole":
        return elements.ShortDipole(p.get("dipole_axis", "x"))
    if kind == "halfwave_dipole":
        return elements.HalfWaveDipole(p.get("dipole_axis", "x"))
    if kind == "cosn":
        return elements.CosineN(float(p.get("cos_n", 1.0)))
    return elements.Isotropic()


def _taper_1d(n, p):
    name = p.get("taper", "uniform")
    if name == "taylor":
        return taper.taylor(n, nbar=int(p.get("nbar", 5)), sll_db=-abs(float(p.get("sll", 35))))
    if name == "chebyshev":
        return taper.chebyshev(n, sll_db=-abs(float(p.get("sll", 30))))
    return taper.get(name, n)


@lru_cache(maxsize=16)
def _array(geom, n, nx, ny, d, element_key):
    el = _element(dict(element_key))
    if geom == "ura":
        return al.URA(nx, ny, dx=d, element=el)
    if geom == "uca":
        # element spacing d (chord) -> radius
        radius = d / (2 * math.sin(math.pi / n)) if n > 1 else 0.0
        return al.UCA(n, radius=radius, element=el)
    return al.ULA(n, d=d, element=el)


@lru_cache(maxsize=16)
def _steering_cut(geom, n, nx, ny, d, element_key, phi, lo, hi, npts):
    """Cached steering matrix and element pattern over a theta cut."""
    arr = _array(geom, n, nx, ny, d, element_key)
    th = np.linspace(lo, hi, npts)
    A = arr.steering(th, phi)
    E = arr.element(th, phi)
    return th, A, E


def _cut(key, w, phi, lo, hi, npts):
    th, A, E = _steering_cut(*key, float(phi), lo, hi, npts)
    return th, (np.asarray(w).conj() @ A) * E


def _element_key(p):
    kind = p.get("element", "isotropic")
    items = [("element", kind)]
    if kind == "cosn":
        items.append(("cos_n", float(p.get("cos_n", 1.0))))
    if kind in ("short_dipole", "halfwave_dipole"):
        items.append(("dipole_axis", p.get("dipole_axis", "x")))
    return tuple(items)


# ----------------------------------------------------------------------------- pattern
def pattern(p):
    geom = p.get("geometry", "ula")
    n = int(p.get("n", 16))
    nx, ny = int(p.get("nx", 8)), int(p.get("ny", 8))
    d = float(p.get("d", 0.5))
    if geom == "ura":
        n = nx * ny
    key = (geom, n, nx, ny, d, _element_key(p))
    arr = _array(*key)
    theta0 = float(p.get("theta0", 0.0))
    phi0 = float(p.get("phi0", 0.0)) if geom != "ula" else 0.0

    # weights: taper x steering, then hardware impairments
    if geom == "ura":
        t = taper.separable(_taper_1d(nx, p), _taper_1d(ny, p))
    elif geom == "uca":
        t = np.ones(n)  # index tapers are meaningless around a ring
    else:
        t = _taper_1d(n, p)
    w = bf.delay_and_sum(arr, theta0, phi0, t)
    rng = np.random.default_rng(int(p.get("seed", 1)))
    bits = int(p.get("bits", 0))
    if bits > 0:
        w = imp.quantize_phase(w, bits, dither=bool(p.get("dither", False)), rng=rng)
    gstd, pstd = float(p.get("gain_std_db", 0.0)), float(p.get("phase_std_deg", 0.0))
    if gstd > 0 or pstd > 0:
        w = imp.apply_errors(w, imp.random_gain_phase(n, gstd, pstd, rng=rng))
    fail = float(p.get("fail_frac", 0.0))
    nfailed = 0
    if fail > 0:
        mask = imp.failed_mask(n, fail, rng=rng)
        nfailed = int(n - mask.sum())
        if nfailed >= n:
            mask[0] = 1.0
            nfailed = n - 1
        w = w * mask

    out = {"geometry": geom, "n": n}
    # main cut through the beam (phi = phi0), used for plots and the cut metrics
    th, f = _cut(key, w, phi0, -90.0, 90.0, CUT_POINTS)
    cm = bf.cut_metrics(th, f)
    out["cut"] = {"theta": _r(th, 1), "db": _r(np.maximum(to_db(f), FLOOR_DB))}

    if geom == "ula":
        thp, fp = _cut(key, w, 0.0, -180.0, 180.0, POLAR_POINTS)
        ref = np.abs(f).max()
        out["polar"] = {"theta": _r(thp, 1),
                        "db": _r(np.maximum(to_db(fp, ref=ref if ref > 0 else None), FLOOR_DB))}
    else:
        if geom == "ura":
            # FFT path; choose n_fft so visible space has ~UV_TARGET samples per axis
            m = int(2 ** round(math.log2(max(16.0, (UV_TARGET - 1) / (2 * d)))))
            m = min(max(m, 32), 512)
            u, v, af = uv_pattern(arr, w, n_fft=m)
            U, V = np.meshgrid(u, v)
            ok = np.isfinite(af)
            if not isinstance(arr.element, elements.Isotropic):
                T, P = uv_to_angles(U, V)
                af = af * arr.element(T, P)
            out["n_fft"] = m
        else:  # UCA: direct evaluation on a modest uv grid
            u = v = np.linspace(-1, 1, 121)
            U, V = np.meshgrid(u, v)
            ok = U**2 + V**2 <= 1.0
            T, P = uv_to_angles(U[ok], V[ok])
            af = np.full(U.shape, np.nan, complex)
            af[ok] = arr.pattern(w, T, P)
        mag = np.abs(af)
        peak = np.nanmax(mag)
        with np.errstate(divide="ignore", invalid="ignore"):
            db = 20 * np.log10(mag / peak)
        db = np.where(ok, np.maximum(db, FLOOR_DB), np.nan)
        out["uv"] = {"u": _r(u, 4), "v": _r(v, 4), "db": _r(db, 1)}

    # metrics (same quantities as beamform.pattern_metrics, with a cheaper directivity
    # grid for non-isotropic elements so we stay inside the interactive budget)
    iso = isinstance(arr.element, elements.Isotropic)
    D = None
    if iso:
        D = bf.directivity(arr, w, theta0, phi0)
    elif not p.get("fast", False):
        D = bf.directivity_numeric(arr, w, theta0, phi0, n_theta=91, n_phi=180)
    gl = bf.grating_lobes(arr, theta0, phi0)
    out["metrics"] = {
        "directivity_dbi": _f(10 * math.log10(D)) if D else None,
        "directivity_method": "closed form" if iso else ("numeric 91x180" if D else "skipped"),
        "array_gain_db": _f(10 * math.log10(max(bf.array_gain(arr, w, theta0, phi0), 1e-30))),
        "hpbw_deg": _f(cm.hpbw),
        "fnbw_deg": _f(cm.fnbw),
        "psll_db": _f(cm.psll_db),
        "taper_efficiency": _f(taper.efficiency(np.abs(w)), 4),
        "peak_angle_deg": _f(cm.peak_angle),
        "grating_lobes": [[_f(a, 2), _f(b, 2)] for a, b in gl],
        "grating_lobe_warning": bool(gl) or cm.grating_lobe,
        "failed_elements": nfailed,
    }
    if geom == "ula":
        out["metrics"]["max_scan_no_grating_deg"] = _f(bf.max_scan_without_grating(d), 2)
    return out


# ----------------------------------------------------------------------------- adaptive
def adaptive_nulling(p):
    n = int(p.get("n", 16))
    d = float(p.get("d", 0.5))
    arr = _array("ula", n, 0, 0, d, (("element", "isotropic"),))
    target = float(p.get("target", 0.0))
    jam = p.get("jammers", [{"theta": 30.0, "jnr": 30.0}])
    jth = np.array([float(j["theta"]) for j in jam], float)
    jnr = np.array([float(j["jnr"]) for j in jam], float)
    snr = float(p.get("snr", 0.0))
    L = int(p.get("L", 64))
    load_db = p.get("loading_db", None)
    loading = 0.0 if load_db is None else 10 ** (float(load_db) / 10)  # x noise power
    with_target = bool(p.get("target_in_training", False))
    rng = np.random.default_rng(int(p.get("seed", 1)))

    doas = list(jth)
    pw = list(jnr)
    if with_target:
        doas = [target] + doas
        pw = [snr] + pw
    X = sim.snapshots(arr, doas=doas, snr_db=pw, L=L, rng=rng)
    Rh = sim.covariance(X)
    a_s = arr.steer(target)
    warn = None
    if L < n and loading < 1e-3:
        loading = 1e-3
        warn = "L < N: the sample covariance is singular, so a minimal diagonal loading was added."
    try:
        w = adaptive.mvdr_weights(Rh, a_s, loading=loading)
        if not np.all(np.isfinite(w)):
            raise np.linalg.LinAlgError
    except np.linalg.LinAlgError:
        loading = max(loading, 1e-3)
        w = adaptive.mvdr_weights(Rh, a_s, loading=loading)
        warn = "Sample covariance is singular (L < N); added minimal diagonal loading."
    wq = bf.delay_and_sum(arr, target)

    R_in = adaptive.interference_covariance(arr, jth, jnr)
    s2 = 10 ** (snr / 10)
    sinr_mvdr = adaptive.sinr(w, a_s, s2, R_in)
    sinr_q = adaptive.sinr(wq, a_s, s2, R_in)
    sinr_opt = adaptive.optimum_sinr(a_s, s2, R_in)
    db = lambda x: 10 * math.log10(max(x, 1e-30))

    key = ("ula", n, 0, 0, d, (("element", "isotropic"),))
    th, fm = _cut(key, w, 0.0, -90.0, 90.0, CUT_POINTS)
    _, fq = _cut(key, wq, 0.0, -90.0, 90.0, CUT_POINTS)
    # both beamformers have unit gain toward the target, so 0 dB there for each
    jam_resp = np.abs(arr.manifold(jth).conj().T @ w) if jth.size else np.array([])
    jam_resp_q = np.abs(arr.manifold(jth).conj().T @ wq) if jth.size else np.array([])
    rmb = adaptive.rmb_expected_loss(n, L) if L >= n else None
    return {
        "theta": _r(th, 1),
        "mvdr_db": _r(np.maximum(to_db(fm, normalize=False), -100.0)),
        "quiescent_db": _r(np.maximum(to_db(fq, normalize=False), -100.0)),
        "jammers": [{"theta": _f(t, 2), "jnr": _f(j, 1),
                     "mvdr_db": _f(20 * math.log10(max(r, 1e-10)), 1),
                     "quiescent_db": _f(20 * math.log10(max(rq, 1e-10)), 1)}
                    for t, j, r, rq in zip(jth, jnr, jam_resp, jam_resp_q)],
        "target": target,
        "sinr_mvdr_db": _f(db(sinr_mvdr), 2),
        "sinr_quiescent_db": _f(db(sinr_q), 2),
        "sinr_opt_db": _f(db(sinr_opt), 2),
        "sinr_loss_db": _f(db(sinr_mvdr) - db(sinr_opt), 2),
        "rmb_expected_loss_db": _f(db(rmb), 2) if rmb else None,
        "loading": _f(loading, 4),
        "warning": warn,
    }


# ----------------------------------------------------------------------------- DOA
def _safe(fn):
    try:
        v = np.asarray(fn(), float)
        return [_f(t, 2) for t in v]
    except Exception as e:  # estimator can fail for degenerate settings
        return {"error": str(e)}


def doa_estimate(p):
    n = int(p.get("n", 10))
    d = float(p.get("d", 0.5))
    arr = _array("ula", n, 0, 0, d, (("element", "isotropic"),))
    src = [float(s) for s in p.get("sources", [-10.0, 15.0])]
    k = len(src)
    snr = float(p.get("snr", 10.0))
    L = int(p.get("L", 200))
    coherent = bool(p.get("coherent", False))
    sm = p.get("smoothing", "none")
    smoothing = None if sm in (None, "none") else sm
    rng = np.random.default_rng(int(p.get("seed", 1)))

    X = sim.snapshots(arr, doas=src, snr_db=snr, L=L, coherent=coherent, rng=rng)
    R = sim.covariance(X)
    grid = np.linspace(-90.0, 90.0, CUT_POINTS)
    pb = doa.bartlett_spectrum(R, arr, grid)
    pc = doa.capon_spectrum(R, arr, grid, loading=1e-6 * np.trace(R).real / n)
    out = {"theta": _r(grid, 1), "true": src}
    out["bartlett_db"] = _r(np.maximum(10 * np.log10(pb / pb.max()), -60.0))
    out["capon_db"] = _r(np.maximum(10 * np.log10(pc / pc.max()), -60.0))
    try:
        est, pm = doa.music(X, arr, k=k, theta=grid, smoothing=smoothing, return_spectrum=True)
        out["music_db"] = _r(np.maximum(10 * np.log10(pm / pm.max()), -60.0))
        out["music"] = [_f(t, 2) for t in est]
    except Exception as e:
        out["music_db"] = None
        out["music"] = {"error": str(e)}
    out["root_music"] = _safe(lambda: doa.root_music(X, arr, k=k, smoothing=smoothing))
    out["esprit"] = _safe(lambda: doa.esprit(X, arr, k=k, smoothing=smoothing))
    out["mdl"] = int(doa.mdl(R, L))
    out["aic"] = int(doa.aic(R, L))
    return out


# ----------------------------------------------------------------------------- dispatch
def ping(p):
    import numpy, scipy
    return {"arraylab": al.__version__, "numpy": numpy.__version__, "scipy": scipy.__version__}


COMMANDS = {"pattern": pattern, "adaptive": adaptive_nulling, "doa": doa_estimate, "ping": ping}


def dispatch(cmd, params_json):
    fn = COMMANDS.get(cmd)
    if fn is None:
        raise ValueError(f"unknown command {cmd!r}")
    return json.dumps(fn(json.loads(params_json) if params_json else {}), allow_nan=False)
