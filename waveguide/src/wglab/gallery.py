"""Interactive HTML gallery built from saved datasets (``output/data``).

The page is a single self-contained ``index.html`` (no external scripts or
fonts): data is embedded as base64 bytes and drawn on ``<canvas>`` with a
little vanilla JavaScript. Figures and animations from ``output/figures`` and
``output/animations`` are linked relatively, so keep the folder structure.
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


def build(outdir="output") -> Path:
    """Write ``outdir/gallery/index.html`` and return its path."""
    out = Path(outdir)
    data = _collect(out / "data")
    data["lut"] = _lut("inferno")
    data["lut_div"] = _lut("RdBu_r")
    figs = sorted(p.name for p in (out / "figures").glob("*.png")) if (out / "figures").exists() else []
    anims = sorted(p.name for p in (out / "animations").glob("*.gif")) if (out / "animations").exists() else []
    html = (_TEMPLATE.replace("__DATA__", json.dumps(data))
            .replace("__FIGS__", json.dumps(figs)).replace("__ANIMS__", json.dumps(anims))
            .replace("__VERSION__", __version__))
    path = out / "gallery" / "index.html"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(html, encoding="utf-8")
    return path


_TEMPLATE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Waveguide Lab Gallery</title>
<style>
:root{--bg:#0e1117;--panel:#171b24;--ink:#e6e9ef;--muted:#9aa4b2;--accent:#ffb000;--line:#2a3140;--blue:#4ea1ff;--red:#ff5d5d}
:root[data-theme="light"]{--bg:#f6f7f9;--panel:#ffffff;--ink:#1b1f27;--muted:#5b6574;--accent:#c47f00;--line:#dde1e7;--blue:#1f6fd1;--red:#d62728}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
header{padding:32px 16px 8px;max-width:1100px;margin:auto}
h1{margin:0 0 6px;font-size:28px} h2{margin:0 0 4px;font-size:20px}
p.lead{color:var(--muted);margin:0 0 8px;max-width:800px}
main{max-width:1100px;margin:auto;padding:0 16px 48px}
section{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:18px;margin:18px 0}
.sub{color:var(--muted);margin:0 0 12px;font-size:14px}
.row{display:flex;gap:18px;flex-wrap:wrap;align-items:flex-start}
.col{flex:1 1 320px;min-width:0}
canvas{width:100%;height:auto;display:block;border-radius:6px;background:#000}
canvas.plot{background:transparent}
label{display:block;font-size:13px;color:var(--muted);margin:10px 0 2px}
input[type=range]{width:100%;accent-color:var(--accent)}
.val{color:var(--ink);font-weight:600;font-variant-numeric:tabular-nums}
.stats{display:flex;gap:10px;flex-wrap:wrap;margin-top:10px}
.stat{background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 12px;min-width:120px}
.stat b{display:block;font-size:18px;font-variant-numeric:tabular-nums}
.stat span{font-size:12px;color:var(--muted)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px}
.grid figure{margin:0;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px}
.grid img{width:100%;border-radius:4px;background:#fff}
.grid figcaption{font-size:12px;color:var(--muted);margin-top:4px;word-break:break-all}
.btns{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px}
.btns button{background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:6px;padding:5px 10px;cursor:pointer}
.btns button.on{border-color:var(--accent);color:var(--accent)}
.toggle{position:fixed;top:12px;right:12px;background:var(--panel);color:var(--ink);border:1px solid var(--line);border-radius:6px;padding:4px 10px;cursor:pointer}
.missing{color:var(--muted);font-style:italic}
footer{color:var(--muted);text-align:center;font-size:12px;padding:20px}
</style>
</head>
<body>
<button class="toggle" id="theme">◐ theme</button>
<header>
<h1>Waveguide Lab</h1>
<p class="lead">A from-scratch finite-difference mode solver and beam propagation method. Drag the sliders: the slab explorer
solves the exact mode equations live in your browser; the device panels replay simulations saved by
<code>python -m wglab demo</code>.</p>
</header>
<main>

<section id="slab">
<h2>1 · Slab waveguide explorer</h2>
<p class="sub">Guided modes drawn as bound states in the index “well”, each at its effective index. Solved live from the
exact TE dispersion equations (u tan u = w, −u cot u = w).</p>
<div class="row">
<div class="col" style="flex:2 1 420px"><canvas id="slabc" class="plot" width="900" height="460"></canvas></div>
<div class="col">
<label>core width d = <span class="val" id="sw_v"></span> µm</label><input id="sw" type="range" min="1" max="24" step="0.1" value="12">
<label>index contrast Δn = <span class="val" id="sd_v"></span></label><input id="sd" type="range" min="0.002" max="0.03" step="0.0005" value="0.01">
<label>wavelength λ₀ = <span class="val" id="sl_v"></span> µm</label><input id="sl" type="range" min="0.6" max="2.0" step="0.01" value="1.55">
<div class="stats"><div class="stat"><b id="s_V"></b><span>V number</span></div><div class="stat"><b id="s_N"></b><span>guided modes</span></div>
<div class="stat"><b id="s_n0"></b><span>n_eff (TE0)</span></div></div>
</div></div>
</section>

<section id="coupler">
<h2>2 · Directional coupler</h2>
<p class="sub">Light launched in the lower guide tunnels to its neighbour and back. The dashed line is the mode-solver prediction
L<sub>c</sub> = π/(β<sub>even</sub> − β<sub>odd</sub>); the red curve is what the BPM actually did.</p>
<div id="coupler_body"></div>
</section>

<section id="mmi">
<h2>3 · 1×2 MMI splitter</h2>
<p class="sub">Self-imaging in a 20 µm wide multimode section. Slide the cut to find where the input re-forms as two copies; the bars
show how much light two output guides at that length would collect.</p>
<div id="mmi_body"></div>
</section>

<section id="bend">
<h2>4 · Bend loss</h2>
<p class="sub">Log-scale intensity in the conformally mapped bend. Tighter bends radiate from the outside of the curve; the loss falls
exponentially with radius.</p>
<div id="bend_body"></div>
</section>

<section id="fiber">
<h2>5 · Fiber modes (2D solver)</h2>
<p class="sub">Scalar LP modes of the few-mode step-index fiber F2 (red/blue = field sign, dashed circle = core).</p>
<div id="fiber_body"></div>
</section>

<section><h2>Animations</h2><div class="grid" id="anims"></div></section>
<section><h2>Figures</h2><div class="grid" id="figs"></div></section>
</main>
<footer>wglab __VERSION__ · generated by <code>python -m wglab gallery</code></footer>

<script>
const D = __DATA__, FIGS = __FIGS__, ANIMS = __ANIMS__;
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const $ = id => document.getElementById(id);
function dec(b64){const s=atob(b64),a=new Uint8Array(s.length);for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i);return a;}

// draw a (nz, nx) uint8 map with z horizontal and x upward
function drawMap(cv, u8, nz, nx, lut){
  cv.width=nz; cv.height=nx; cv.style.aspectRatio='2.4 / 1'; const c=cv.getContext('2d'), im=c.createImageData(nz,nx);
  for(let iz=0;iz<nz;iz++)for(let ix=0;ix<nx;ix++){const v=u8[iz*nx+ix],p=((nx-1-ix)*nz+iz)*4;
    im.data[p]=lut[3*v];im.data[p+1]=lut[3*v+1];im.data[p+2]=lut[3*v+2];im.data[p+3]=255;}
  c.putImageData(im,0,0);
}
// overlay canvas with vertical marker lines (fractions of width)
function overlay(base, marks){
  let o=base.nextElementSibling; if(!o||o.tagName!=='CANVAS'||!o.classList.contains('ov')){o=document.createElement('canvas');o.className='ov plot';
    o.style.cssText='position:absolute;left:0;top:0;width:100%;height:100%;background:transparent';base.parentNode.style.position='relative';base.after(o);}
  o.width=base.clientWidth*2; o.height=base.clientHeight*2; const c=o.getContext('2d'); c.clearRect(0,0,o.width,o.height);
  for(const m of marks){c.strokeStyle=m.color;c.setLineDash(m.dash||[]);c.lineWidth=2;c.beginPath();c.moveTo(m.f*o.width,0);c.lineTo(m.f*o.width,o.height);c.stroke();
    if(m.label){c.setLineDash([]);c.fillStyle=m.color;c.font='22px system-ui';c.fillText(m.label,m.f*o.width+6,m.y||26);}}
}
// tiny line-plot helper
function plot(cv, series, opt){
  const W=cv.width,H=cv.height,c=cv.getContext('2d'); c.clearRect(0,0,W,H);
  const L=92,R=16,T=16,B=50, ink=css('--ink'), mut=css('--muted'), line=css('--line');
  const xs=series.flatMap(s=>s.x), ys=series.flatMap(s=>s.y);
  const x0=opt.xmin??Math.min(...xs), x1=opt.xmax??Math.max(...xs);
  let y0=opt.ymin??Math.min(...ys), y1=opt.ymax??Math.max(...ys);
  const lg=!!opt.logy; const fy=v=>lg?Math.log10(v):v; if(lg){y0=Math.log10(y0);y1=Math.log10(y1);}
  const X=v=>L+(v-x0)/(x1-x0)*(W-L-R), Y=v=>H-B-(fy(v)-y0)/(y1-y0)*(H-T-B);
  c.strokeStyle=line;c.lineWidth=1;c.strokeRect(L,T,W-L-R,H-T-B);
  c.fillStyle=mut;c.font='20px system-ui';c.textAlign='center';
  for(let i=0;i<=4;i++){const v=x0+(x1-x0)*i/4;c.fillText(+v.toPrecision(3),X(v),H-B+24);}
  c.textAlign='right';
  for(let i=0;i<=4;i++){const t=y0+(y1-y0)*i/4,v=lg?Math.pow(10,t):t;c.fillText(lg?v.toExponential(0):+v.toPrecision(3),L-8,Y(v)+6);}
  c.textAlign='center';c.fillText(opt.xlabel||'',L+(W-L-R)/2,H-6);
  c.save();c.translate(16,T+(H-T-B)/2);c.rotate(-Math.PI/2);c.fillText(opt.ylabel||'',0,0);c.restore();
  for(const s of series){c.strokeStyle=s.color||ink;c.fillStyle=s.color||ink;c.lineWidth=s.width||3;c.setLineDash(s.dash||[]);
    if(s.dots){for(let i=0;i<s.x.length;i++){c.beginPath();c.arc(X(s.x[i]),Y(s.y[i]),s.r||6,0,7);s.fill?c.fill():c.stroke();}}
    else{c.beginPath();s.x.forEach((v,i)=>i?c.lineTo(X(v),Y(s.y[i])):c.moveTo(X(v),Y(s.y[i])));c.stroke();}}
  c.setLineDash([]);
  if(opt.vlines)for(const v of opt.vlines){c.strokeStyle=v.color;c.setLineDash(v.dash||[6,6]);c.lineWidth=2;c.beginPath();c.moveTo(X(v.x),T);c.lineTo(X(v.x),H-B);c.stroke();
    c.setLineDash([]);if(v.label){c.fillStyle=v.color;c.textAlign='left';c.fillText(v.label,X(v.x)+6,T+22);}}
  return {X,Y};
}
const missing = (el, what) => { $(el).innerHTML = `<p class="missing">No ${what} data yet — run <code>python -m wglab demo</code>.</p>`; };

// ---------------------------------------------------------------- 1. slab (live)
function slabModes(d,nco,ncl,lam){
  const k0=2*Math.PI/lam,a=d/2,V=k0*a*Math.sqrt(nco*nco-ncl*ncl),out=[];
  for(let m=0;m*Math.PI/2<V;m++){
    const f=u=>(m%2==0?u*Math.tan(u):-u/Math.tan(u))-Math.sqrt(Math.max(V*V-u*u,0));
    let lo=m*Math.PI/2+1e-12, hi=Math.min((m+1)*Math.PI/2,V)-1e-12; if(!(f(lo)<0&&f(hi)>0))continue;
    for(let i=0;i<100;i++){const mid=(lo+hi)/2;(f(mid)>0)?hi=mid:lo=mid;}
    const u=(lo+hi)/2,w=Math.sqrt(V*V-u*u);out.push({m,u,w,neff:Math.sqrt(nco*nco-(u/(a*k0))**2)});}
  return {V,modes:out,a};
}
function drawSlab(){
  const d=+$('sw').value, dn=+$('sd').value, lam=+$('sl').value, ncl=1.45, nco=ncl+dn;
  $('sw_v').textContent=d.toFixed(1); $('sd_v').textContent=dn.toFixed(4); $('sl_v').textContent=lam.toFixed(2);
  const {V,modes,a}=slabModes(d,nco,ncl,lam); $('s_V').textContent=V.toFixed(2); $('s_N').textContent=modes.length;
  $('s_n0').textContent=modes.length?modes[0].neff.toFixed(5):'–';
  const cv=$('slabc'),c=cv.getContext('2d'),W=cv.width,H=cv.height; c.clearRect(0,0,W,H);
  const xr=Math.max(14,d*0.9),X=x=>(x+xr)/(2*xr)*W, ylo=ncl-0.08*dn, yhi=nco+0.12*dn, Y=n=>H-(n-ylo)/(yhi-ylo)*H;
  c.fillStyle=css('--line'); c.fillRect(X(-a),Y(nco),X(a)-X(-a),Y(ylo)-Y(nco)); c.fillRect(0,Y(ncl),W,Y(ylo)-Y(ncl));
  const cols=['#4ea1ff','#ff5d5d','#3ccf6e','#b78cff','#ffb000','#2ad4e6','#ff8fc8','#c2a37a'];
  modes.forEach((md,i)=>{const col=cols[i%8],k=md.u/a,g=md.w/a; c.strokeStyle=col;c.globalAlpha=.5;c.setLineDash([4,6]);c.lineWidth=1;
    c.beginPath();c.moveTo(0,Y(md.neff));c.lineTo(W,Y(md.neff));c.stroke();c.globalAlpha=1;c.setLineDash([]);c.lineWidth=3;c.beginPath();
    for(let px=0;px<=W;px+=2){const x=px/W*2*xr-xr,ax=Math.abs(x);let f;
      if(md.m%2==0)f=ax<=a?Math.cos(k*x):Math.cos(md.u)*Math.exp(-g*(ax-a));else f=ax<=a?Math.sin(k*x):Math.sign(x)*Math.sin(md.u)*Math.exp(-g*(ax-a));
      const y=Y(md.neff+0.4*dn/Math.max(modes.length,1.5)*f); px?c.lineTo(px,y):c.moveTo(px,y);} c.stroke();
    c.fillStyle=col;c.font='bold 20px system-ui';c.fillText('TE'+md.m,8,Y(md.neff)-6);});
  c.fillStyle=css('--muted');c.font='18px system-ui';c.fillText('n_core = '+nco.toFixed(3),W-170,Y(nco)-6);c.fillText('n_clad = '+ncl.toFixed(3)+' (cutoff)',W-250,Y(ncl)-6);
}
['sw','sd','sl'].forEach(id=>$(id).addEventListener('input',drawSlab));

// ---------------------------------------------------------------- 2. coupler
function initCoupler(){
  const C=D.coupler; if(!C) return missing('coupler_body','coupler');
  $('coupler_body').innerHTML=`<div class="row"><div class="col" style="flex:2 1 460px"><div><canvas id="cmap"></canvas></div>
   <canvas id="cplot" class="plot" width="960" height="300"></canvas></div><div class="col">
   <label>gap = <span class="val" id="cg_v"></span> µm</label><input id="cg" type="range" min="0" max="${C.gaps.length-1}" step="1" value="${Math.floor(C.gaps.length/2)}">
   <div class="stats"><div class="stat"><b id="c_p"></b><span>L_c predicted (µm)</span></div><div class="stat"><b id="c_f"></b><span>L_c from BPM (µm)</span></div>
   <div class="stat"><b id="c_e"></b><span>difference</span></div></div>
   <p class="sub" style="margin-top:12px">x: ${C.xmin} … ${C.xmax} µm (vertical), z: 0 … 2 L<sub>c</sub> (horizontal)</p></div></div>`;
  const maps=C.maps.map(dec);
  const draw=()=>{const i=+$('cg').value,[lp,lf,zmax]=C.lc[i]; $('cg_v').textContent=C.gaps[i].toFixed(2);
    drawMap($('cmap'),maps[i],C.nz,C.nx,D.lut); overlay($('cmap'),[{f:lp/zmax,color:'#ffffff',dash:[8,8],label:'L_c'}]);
    $('c_p').textContent=lp.toFixed(1);$('c_f').textContent=lf.toFixed(1);$('c_e').textContent=(100*(lf/lp-1)).toFixed(3)+' %';
    const z=C.P2[i].map((_,k)=>k/(C.P2[i].length-1)*zmax);
    plot($('cplot'),[{x:z,y:z.map(v=>Math.sin(Math.PI*v/(2*lp))**2),color:css('--muted'),dash:[6,6],width:2},{x:z,y:C.P2[i],color:css('--red')}],
      {ymin:0,ymax:1.05,xlabel:'z (µm)',ylabel:'P₂ / P₀',vlines:[{x:lp,color:css('--accent'),label:'predicted L_c'}]});};
  $('cg').addEventListener('input',draw); draw(); window.addEventListener('resize',draw);
}

// ---------------------------------------------------------------- 3. MMI
function initMMI(){
  const M=D.mmi; if(!M) return missing('mmi_body','MMI');
  $('mmi_body').innerHTML=`<div class="row"><div class="col" style="flex:2 1 460px"><div><canvas id="mmap"></canvas></div>
   <canvas id="mplot" class="plot" width="960" height="280"></canvas></div><div class="col">
   <label>MMI length L = <span class="val" id="ml_v"></span> µm</label><input id="ml" type="range" min="0" max="${M.z.length-1}" step="1" value="0">
   <canvas id="mbar" class="plot" width="500" height="300"></canvas>
   <div class="stats"><div class="stat"><b>${M.L_pred.toFixed(0)}</b><span>3L_π/8 (µm)</span></div><div class="stat"><b>${M.L_bpm.toFixed(0)}</b><span>BPM optimum (µm)</span></div>
   <div class="stat"><b>${M.L_mpa.toFixed(0)}</b><span>modal analysis (µm)</span></div></div></div></div>`;
  const u8=dec(M.map); let i0=M.z.reduce((b,v,i)=>Math.abs(v-M.L_pred)<Math.abs(M.z[b]-M.L_pred)?i:b,0); $('ml').value=i0;
  const z0=M.z[0],z1=M.z[M.z.length-1], tot=M.eta1.map((v,i)=>v+M.eta2[i]);
  const draw=()=>{const i=+$('ml').value,L=M.z[i]; $('ml_v').textContent=L.toFixed(0);
    drawMap($('mmap'),u8,M.nz,M.nx,D.lut);
    overlay($('mmap'),[{f:(L-z0)/(z1-z0),color:'#ffffff',label:'cut'},{f:(M.L_pred-z0)/(z1-z0),color:'#7fdbff',dash:[6,6],label:'3Lπ/8',y:52}]);
    plot($('mplot'),[{x:M.z,y:tot,color:css('--red')}],{xmin:z0,xmax:z1,ymin:0,ymax:1.05,xlabel:'z from MMI entrance (µm)',ylabel:'η₁+η₂',
      vlines:[{x:L,color:css('--accent'),dash:[],label:''},{x:M.L_pred,color:css('--blue'),label:'3Lπ/8'}]});
    const c=$('mbar').getContext('2d'),W=500,H=300;c.clearRect(0,0,W,H);
    [[M.eta1[i],'out 1',css('--blue')],[M.eta2[i],'out 2',css('--red')]].forEach(([v,lab,col],k)=>{const x=90+k*200,h=v*(H-70);
      c.fillStyle=col;c.fillRect(x,H-40-h,120,h);c.fillStyle=css('--ink');c.font='22px system-ui';c.textAlign='center';
      c.fillText((100*v).toFixed(1)+' %',x+60,H-48-h);c.fillStyle=css('--muted');c.fillText(lab,x+60,H-12);});
    c.strokeStyle=css('--muted');c.setLineDash([6,6]);c.beginPath();c.moveTo(60,H-40-0.5*(H-70));c.lineTo(W-20,H-40-0.5*(H-70));c.stroke();c.setLineDash([]);};
  $('ml').addEventListener('input',draw); draw(); window.addEventListener('resize',draw);
}

// ---------------------------------------------------------------- 4. bend
function initBend(){
  const B=D.bend; if(!B) return missing('bend_body','bend');
  $('bend_body').innerHTML=`<div class="row"><div class="col" style="flex:2 1 460px"><canvas id="bmap"></canvas>
   <p class="sub">x: ${B.xmin} … ${B.xmax} µm (outside of the bend is up), z: 0 … ${(B.zmax/1000).toFixed(1)} mm; colour: log₁₀ intensity, 50 dB range</p></div>
   <div class="col"><label>radius R = <span class="val" id="br_v"></span> mm</label><input id="br" type="range" min="0" max="${B.radii.length-1}" step="1" value="1">
   <canvas id="bplot" class="plot" width="600" height="420"></canvas><div class="stats"><div class="stat"><b id="b_l"></b><span>loss (dB/mm)</span></div>
   <div class="stat"><b id="b_t"></b><span>loss per 90° turn (dB)</span></div></div></div></div>`;
  const maps=B.maps.map(dec), R=B.radii.map(r=>r/1000);
  const draw=()=>{const i=+$('br').value; $('br_v').textContent=R[i].toFixed(2); drawMap($('bmap'),maps[i],B.nz,B.nx,D.lut);
    $('b_l').textContent=B.loss[i].toExponential(2); $('b_t').textContent=(B.loss[i]*Math.PI/2*B.radii[i]/1000).toPrecision(3);
    plot($('bplot'),[{x:R,y:B.loss,color:css('--red'),dots:true},{x:[R[i]],y:[B.loss[i]],color:css('--accent'),dots:true,fill:true,r:9}],
      {logy:true,ymin:Math.min(...B.loss)/2,ymax:Math.max(...B.loss)*2,xlabel:'R (mm)',ylabel:'loss (dB/mm)'});};
  $('br').addEventListener('input',draw); draw();
}

// ---------------------------------------------------------------- 5. fiber
function initFiber(){
  const F=D.fiber; if(!F) return missing('fiber_body','fiber');
  $('fiber_body').innerHTML='<div class="grid" id="fgrid"></div>';
  F.modes.forEach((m,k)=>{const fig=document.createElement('figure');fig.innerHTML=`<canvas id="fm${k}"></canvas><figcaption><b>${m.label}</b> · n_eff = ${m.neff.toFixed(6)}</figcaption>`;
    $('fgrid').appendChild(fig); const cv=$('fm'+k); const u8=dec(m.data), n=F.n; cv.width=n;cv.height=n;const c=cv.getContext('2d'),im=c.createImageData(n,n);
    for(let iy=0;iy<n;iy++)for(let ix=0;ix<n;ix++){const v=u8[iy*n+ix],p=((n-1-iy)*n+ix)*4;im.data[p]=D.lut_div[3*v];im.data[p+1]=D.lut_div[3*v+1];im.data[p+2]=D.lut_div[3*v+2];im.data[p+3]=255;}
    c.putImageData(im,0,0); c.strokeStyle='#222';c.setLineDash([3,3]);c.beginPath();c.arc(n/2,n/2,F.radius/F.lim*n/2,0,7);c.stroke();});
}

// ---------------------------------------------------------------- media
function media(){
  $('anims').innerHTML=ANIMS.length?ANIMS.map(f=>`<figure><img loading="lazy" src="../animations/${f}" alt="${f}"><figcaption>${f}</figcaption></figure>`).join(''):'<p class="missing">No animations yet.</p>';
  $('figs').innerHTML=FIGS.length?FIGS.map(f=>`<figure><a href="../figures/${f}"><img loading="lazy" src="../figures/${f}" alt="${f}"></a><figcaption>${f}</figcaption></figure>`).join(''):'<p class="missing">No figures yet.</p>';
}
function all(){drawSlab();initCoupler();initMMI();initBend();initFiber();}
$('theme').addEventListener('click',()=>{const r=document.documentElement;r.dataset.theme=r.dataset.theme==='light'?'dark':'light';try{localStorage.setItem('wgtheme',r.dataset.theme)}catch(e){};all();});
try{const t=localStorage.getItem('wgtheme');if(t)document.documentElement.dataset.theme=t;}catch(e){}
all(); media();
</script>
</body>
</html>
"""
