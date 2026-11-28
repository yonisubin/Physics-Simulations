"""The in-browser engine (src/wglab/web/engine.js) must agree with the Python solver.

Runs a small Node.js script; skipped when ``node`` is not installed.
"""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from wglab import analytic
from wglab.grid import Grid1D
from wglab.modesolver import solve_modes_1d
from wglab.reference import coupler
from wglab.validation import boundary_reflection

ENGINE = Path(__file__).resolve().parents[1] / "src" / "wglab" / "web" / "engine.js"

SCRIPT = r"""
const WG = require(process.argv[1]);
const lam = 1.55, k0 = 2 * Math.PI / lam, out = {};
let g = WG.makeGrid(-30, 30, 0.05);
const s2 = WG.structures.straight({ width: 12, nCore: 1.46, nClad: 1.45 });
out.s2 = WG.solveModes(WG.indexAt(s2, g, 0), g, k0, 1.45, 6).map(m => m.neff);
g = WG.makeGrid(-40, 40, 0.05);
const dc = WG.structures.coupler({ width: 4, gap: 3, nCore: 1.46, nClad: 1.45 });
const n2 = WG.indexAt(dc, g, 0);
const e = WG.solveModes(n2, g, k0, 1.45, 1, { symmetry: 1 })[0], o = WG.solveModes(n2, g, k0, 1.45, 1, { symmetry: -1 })[0];
out.Lc = Math.PI / (e.beta - o.beta);
const iso = WG.structures.straight({ width: 4, nCore: 1.46, nClad: 1.45, center: dc.c1 });
const lm = WG.solveModes(WG.indexAt(iso, g, 0), g, k0, 1.45, 1)[0];
const p = new WG.Propagator({ structure: dc, grid: g, lam, A0re: lm.f, nRef: (e.neff + o.neff) / 2, dz: out.Lc / 400 });
const z = [], P2 = [], p0 = p.power();
for (let s = 0; s <= 600; s += 2) { if (s) p.run(2); let a = 0; for (let i = 0; i < g.n; i++) if (g.x[i] > 0) a += p.re[i] ** 2 + p.im[i] ** 2; z.push(p.z); P2.push(a * g.dx / p0); }
out.Lc_bpm = WG.firstPeak(z, P2);
out.power_drift = Math.abs(p.power() / p0 - 1);
g = WG.makeGrid(-40, 40, 0.1);
const kx = k0 * 1.45 * Math.sin(5 * Math.PI / 180), re = new Float64Array(g.n), im = new Float64Array(g.n);
for (let i = 0; i < g.n; i++) { const a = Math.exp(-(((g.x[i] + 10) / 10) ** 2)); re[i] = a * Math.cos(kx * g.x[i]); im[i] = a * Math.sin(kx * g.x[i]); }
const t = new WG.Propagator({ structure: WG.structures.uniform({ nClad: 1.45 }), grid: g, lam, A0re: re, A0im: im, nRef: 1.45, dz: 1 });
const q0 = t.power(); t.run(2500); out.tbc = t.power() / q0;
console.log(JSON.stringify(out));
"""


@pytest.fixture(scope="module")
def js():
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed")
    r = subprocess.run([node, "-e", SCRIPT, str(ENGINE)], capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_modes_match_analytic(js):
    exact = analytic.slab_te_neff(12, 1.46, 1.45, 1.55)
    assert len(js["s2"]) == len(exact)
    for a, b in zip(js["s2"], exact):
        assert abs(a - b) < 1e-6


def test_coupling_length_matches_python(js):
    sm = solve_modes_1d(coupler(3.0), Grid1D.from_spacing(-40, 40, 0.05), 1.55)
    assert js["Lc"] == pytest.approx(analytic.coupling_length(sm[0].beta, sm[1].beta), rel=1e-6)
    assert js["Lc_bpm"] == pytest.approx(js["Lc"], rel=5e-3)


def test_power_and_boundary(js):
    assert js["power_drift"] < 2e-3          # TBC lets a little radiation out
    py, _ = boundary_reflection("cn", "tbc")
    assert js["tbc"] == pytest.approx(py, rel=1e-3)
