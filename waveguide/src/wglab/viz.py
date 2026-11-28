"""Plotting helpers (spec §6.7). Every function returns a Matplotlib ``Figure``
and never calls ``plt.show()``."""

from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from matplotlib.colors import LogNorm

# ----------------------------------------------------------------------------- style

INTENSITY_CMAP = "inferno"
FIELD_CMAP = "RdBu_r"
MODE_COLORS = ["#1f77b4", "#d62728", "#2ca02c", "#9467bd", "#ff7f0e", "#17becf", "#8c564b", "#e377c2"]
CORE_COLOR = "#cfd8e3"
OUTLINE_COLOR = "#7fdbff"

STYLE = {
    "figure.dpi": 110,
    "savefig.dpi": 150,
    "savefig.bbox": "tight",
    "font.size": 10,
    "axes.titlesize": 11,
    "axes.titleweight": "bold",
    "axes.labelsize": 10,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "axes.grid": False,
    "legend.frameon": False,
    "image.cmap": INTENSITY_CMAP,
}


@contextmanager
def style():
    with plt.rc_context(STYLE):
        yield


def save(fig, path, close: bool = True) -> Path:
    """Save ``fig`` (creating folders) and close it."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path)
    if close:
        plt.close(fig)
    return path


def _fig(nrows=1, ncols=1, figsize=(7, 4), **kw):
    with style():
        fig, ax = plt.subplots(nrows, ncols, figsize=figsize, **kw)
    return fig, ax


# ----------------------------------------------------------------------------- modes 1D

def plot_modes_1d(profile, modes, grid, title: str | None = None, scale: float | None = None,
                  analytic: dict | None = None):
    """'Potential-well' picture of guided modes.

    The refractive index profile is drawn as a well; each mode is drawn as a
    curve sitting on a horizontal line at its own n_eff — the same picture as
    bound states drawn at their energies in a quantum well. ``analytic`` may map
    mode index → analytic field for dashed overlays.
    """
    with style():
        fig, ax = plt.subplots(figsize=(7.5, 4.5))
        x = grid.x
        n = np.real(profile.n(grid, smoothing=False))
        ncl, nco = float(np.min(n)), float(np.max(n))
        dn = nco - ncl
        ax.fill_between(x, ncl - 0.08 * dn, n, color=CORE_COLOR, step="mid", zorder=0, label="index n(x)")
        ax.plot(x, n, color="#5a6b7d", lw=1.2, drawstyle="steps-mid", zorder=1)
        if scale is None:
            spacing = dn / max(len(modes), 1)
            scale = 0.42 * spacing / max(np.max(np.abs(m.field)) for m in modes) if modes else 1
        for i, m in enumerate(modes):
            c = MODE_COLORS[i % len(MODE_COLORS)]
            ne = float(np.real(m.neff))
            ax.axhline(ne, color=c, lw=0.6, ls=":", zorder=1)
            ax.plot(x, ne + scale * np.real(m.field), color=c, lw=2, zorder=3,
                    label=f"{m.label}: n_eff = {ne:.5f}")
            if analytic and i in analytic:
                ax.plot(x, ne + scale * analytic[i], color="k", lw=1, ls="--", zorder=4,
                        label="analytic" if i == 0 else None)
        ax.set_xlabel("x (µm)")
        ax.set_ylabel("refractive index / n_eff")
        ax.set_ylim(ncl - 0.1 * dn, nco + 0.12 * dn)
        ax.set_xlim(x[0], x[-1])
        ax.legend(loc="upper right", fontsize=8)
        ax.set_title(title or "Guided modes")
        fig.tight_layout()
    return fig


def plot_dispersion(xvals, numeric: list[list[float]], analytic_x, analytic: list[list[float]],
                    xlabel="core width d (µm)", ylabel="n_eff", title="Dispersion: n_eff vs width",
                    n_core=None, n_clad=None, labels_prefix="TE"):
    """Numerical points over analytic curves. ``numeric[i]`` / ``analytic[i]``
    are the n_eff lists at ``xvals[i]`` / ``analytic_x[i]``."""
    with style():
        fig, ax = plt.subplots(figsize=(7, 4.5))
        nmax = max(len(a) for a in analytic)
        for m in range(nmax):
            xa = [x for x, a in zip(analytic_x, analytic) if len(a) > m]
            ya = [a[m] for a in analytic if len(a) > m]
            c = MODE_COLORS[m % len(MODE_COLORS)]
            ax.plot(xa, ya, color=c, lw=1.8, label="exact (analytic)" if m == 0 else None)
            ax.text(xa[-1], ya[-1], f" {labels_prefix}{m}", color=c, fontsize=9, va="center", fontweight="bold")
            xn = [x for x, a in zip(xvals, numeric) if len(a) > m]
            yn = [a[m] for a in numeric if len(a) > m]
            ax.plot(xn, yn, "o", color=c, ms=5, mfc="white", mew=1.5,
                    label="FD mode solver" if m == 0 else None)
        ax.set_xlim(right=max(analytic_x) * 1.07)
        if n_core is not None:
            ax.axhline(n_core, color="0.5", lw=0.8, ls="--")
            ax.text(ax.get_xlim()[0], n_core, " n_core", va="bottom", fontsize=8, color="0.4")
        if n_clad is not None:
            ax.axhline(n_clad, color="0.5", lw=0.8, ls="--")
            ax.text(ax.get_xlim()[0], n_clad, " n_clad (cutoff)", va="bottom", fontsize=8, color="0.4")
        ax.set_xlabel(xlabel)
        ax.set_ylabel(ylabel)
        ax.set_title(title)
        ax.legend(fontsize=8, loc="upper left", bbox_to_anchor=(0.0, 0.94))
        fig.tight_layout()
    return fig


def plot_convergence(hs, errors: dict, xlabel="grid spacing h (µm)", ylabel="|Δn_eff|",
                     title="Convergence", ref_order: float = 2.0):
    """Log–log error vs step with a reference slope line. ``errors`` maps a
    label → error array (same length as ``hs``)."""
    from .analysis import convergence_order

    hs = np.asarray(hs)
    with style():
        fig, ax = plt.subplots(figsize=(6, 4.5))
        for i, (lab, err) in enumerate(errors.items()):
            err = np.abs(np.asarray(err))
            p = convergence_order(hs, err)
            ax.loglog(hs, err, "o-", color=MODE_COLORS[i % len(MODE_COLORS)], lw=1.6, ms=5,
                      label=f"{lab}  (slope {p:.2f})")
        e0 = np.abs(np.asarray(list(errors.values())[0]))
        ref = e0[0] * (hs / hs[0]) ** ref_order * 1.8
        ax.loglog(hs, ref, "k--", lw=1, label=f"reference h^{ref_order:g}")
        ax.set_xlabel(xlabel)
        ax.set_ylabel(ylabel)
        ax.set_title(title)
        ax.legend(fontsize=8)
        ax.grid(True, which="both", alpha=0.25)
        fig.tight_layout()
    return fig


# ----------------------------------------------------------------------------- propagation

def _outline(ax, result, z_scale):
    core = getattr(result, "core", None)
    if core is None or not np.any(core) or np.all(core):
        return
    try:
        ax.contour(result.z * z_scale, result.x, core.T.astype(float), levels=[0.5],
                   colors=OUTLINE_COLOR, linewidths=0.7, alpha=0.8)
    except Exception:  # pragma: no cover
        pass


def plot_propagation(result, ax=None, log: bool = False, outline: bool = True, z_unit: str = "µm",
                     title: str | None = None, vmin_db: float = -40, colorbar: bool = True,
                     xlim=None, saturate: float | None = None):
    """Intensity map |A(x, z)|² with z horizontal and the waveguide outline drawn.

    ``saturate`` (e.g. 99.5) clips the colour scale at that percentile, useful
    when a bright launch spot would otherwise dominate.
    """
    z_scale = 1e-3 if z_unit == "mm" else 1.0
    I = np.abs(result.fields) ** 2
    I = I / (np.percentile(I, saturate) if saturate else I.max())
    I = np.clip(I, 0, 1)
    with style():
        own_fig = ax is None
        if own_fig:
            fig, ax = plt.subplots(figsize=(9, 3.6))
        else:
            fig = ax.figure
        ext = [result.z[0] * z_scale, result.z[-1] * z_scale, result.x[0], result.x[-1]]
        if log:
            norm = LogNorm(vmin=10 ** (vmin_db / 10), vmax=1)
            im = ax.imshow(np.clip(I.T, 10 ** (vmin_db / 10), 1), origin="lower", aspect="auto", extent=ext,
                           norm=norm, cmap=INTENSITY_CMAP, interpolation="bilinear")
        else:
            im = ax.imshow(I.T, origin="lower", aspect="auto", extent=ext, cmap=INTENSITY_CMAP,
                           vmin=0, vmax=1, interpolation="bilinear")
        if outline:
            _outline(ax, result, z_scale)
        ax.set_xlabel(f"propagation distance z ({z_unit})")
        ax.set_ylabel("x (µm)")
        if xlim is not None:
            ax.set_ylim(*xlim)
        if title:
            ax.set_title(title)
        if colorbar:
            cb = fig.colorbar(im, ax=ax, pad=0.01, fraction=0.04)
            cb.set_label("|A|² (norm.)" + (" log" if log else ""))
        if own_fig:
            fig.tight_layout()
    return fig


def plot_transfer(z, P1, P2, Lc_pred: float | None = None, Lc_fit: float | None = None, ax=None,
                  z_unit="µm", title="Power transfer between guides"):
    """P1(z), P2(z) with predicted (mode solver) and fitted (BPM) L_c marked."""
    zs = 1e-3 if z_unit == "mm" else 1.0
    with style():
        if ax is None:
            fig, ax = plt.subplots(figsize=(9, 3))
        else:
            fig = ax.figure
        ax.plot(z * zs, P1, color="#1f77b4", lw=2, label="P₁ (launch guide)")
        ax.plot(z * zs, P2, color="#d62728", lw=2, label="P₂ (neighbour)")
        if Lc_pred:
            ax.plot(z * zs, np.sin(np.pi * z / (2 * Lc_pred)) ** 2 * (P1[0] + P2[0]), "k:", lw=1.2,
                    label="prediction sin²(πz/2L_c)")
            for k in range(1, int(z[-1] / Lc_pred) + 1):
                ax.axvline(k * Lc_pred * zs, color="0.3", lw=0.8, ls="--")
            ax.text(Lc_pred * zs, 1.02, f" L_c = {Lc_pred:.1f} µm (predicted)", fontsize=8, va="bottom")
        if Lc_fit:
            ax.text(Lc_pred * zs if Lc_pred else Lc_fit * zs, 0.5,
                    f"  measured in simulation: {Lc_fit:.1f} µm" + (f"\n  difference {100 * (Lc_fit / Lc_pred - 1):+.3f} %" if Lc_pred else ""),
                    fontsize=8, va="center", bbox=dict(fc="white", ec="0.8", alpha=0.9))
        ax.set_ylim(-0.03, 1.12)
        ax.set_xlim(z[0] * zs, z[-1] * zs)
        ax.set_xlabel(f"z ({z_unit})")
        ax.set_ylabel("fraction of power")
        ax.set_title(title)
        ax.legend(fontsize=8, loc="upper center", bbox_to_anchor=(0.5, -0.22), ncol=3)
    return fig


def plot_coupler_headline(result, z, P1, P2, Lc_pred, Lc_fit, gap, xlim=(-12, 12)):
    """The README headline figure: BPM intensity map above the transfer curve."""
    with style():
        fig, (a1, a2) = plt.subplots(2, 1, figsize=(10, 6), sharex=True,
                                     gridspec_kw={"height_ratios": [1.3, 1]})
        plot_propagation(result, ax=a1, colorbar=False, xlim=xlim, z_unit="µm")
        a1.set_xlabel("")
        a1.set_title(f"Directional coupler (gap {gap:g} µm): light tunnels between guides")
        plot_transfer(z, P1, P2, Lc_pred, Lc_fit, ax=a2, title="")
        fig.tight_layout()
    return fig


def plot_supermodes(profile, modes, grid, title="The two shared patterns of a coupled pair (supermodes)"):
    """Even and odd supermodes over the two-guide index profile."""
    with style():
        fig, ax = plt.subplots(figsize=(7, 3.6))
        x = grid.x
        n = np.real(profile.n(grid, smoothing=False))
        ax2 = ax.twinx()
        ax2.fill_between(x, n.min(), n, color=CORE_COLOR, step="mid", zorder=0, lw=0)
        ax2.set_yticks([])
        ax2.spines["right"].set_visible(False)
        ax.set_zorder(ax2.get_zorder() + 1)
        ax.patch.set_visible(False)
        names = ["even", "odd"]
        for i, m in enumerate(modes[:2]):
            ax.plot(x, np.real(m.field), color=MODE_COLORS[i], lw=2,
                    label=f"{names[i]}: n_eff = {np.real(m.neff):.6f}")
        ax.axhline(0, color="0.6", lw=0.6)
        ax.set_xlabel("x (µm)")
        ax.set_ylabel("field ψ(x)")
        ax.set_title(title)
        ax.legend(fontsize=8, loc="upper right")
        fig.tight_layout()
    return fig


def plot_lc_vs_gap(gaps, Lc_pred, Lc_bpm, fit=None, title="Coupling length grows exponentially with the gap"):
    with style():
        fig, ax = plt.subplots(figsize=(6, 4.2))
        ax.semilogy(gaps, Lc_pred, "-", color="#1f77b4", lw=2, label="predicted from the modes: π/(β_e − β_o)")
        ax.semilogy(gaps, Lc_bpm, "o", color="#d62728", ms=7, mfc="white", mew=2, label="measured in the beam simulation")
        if fit is not None:
            a, b, r2 = fit
            gg = np.linspace(min(gaps), max(gaps), 50)
            ax.semilogy(gg, np.exp(a * gg + b), "k:", lw=1, label=f"exp fit, R² = {r2:.5f}")
        ax.set_xlabel("gap g (µm)")
        ax.set_ylabel("coupling length L_c (µm)")
        ax.set_title(title)
        ax.legend(fontsize=8)
        ax.grid(True, which="both", alpha=0.25)
        fig.tight_layout()
    return fig


def plot_cut(x, fields: dict, profile_n=None, title="", xlabel="x (µm)", ylabel="|A|²"):
    """Overlay transverse cuts (label → array)."""
    with style():
        fig, ax = plt.subplots(figsize=(7, 3.6))
        if profile_n is not None:
            ax2 = ax.twinx()
            ax2.fill_between(x, np.min(profile_n), profile_n, color=CORE_COLOR, step="mid", zorder=0, lw=0)
            ax2.set_yticks([])
            ax.set_zorder(ax2.get_zorder() + 1)
            ax.patch.set_visible(False)
        for i, (lab, f) in enumerate(fields.items()):
            ax.plot(x, f, lw=2 if i == 0 else 1.5, ls="-" if i == 0 else "--",
                    color=MODE_COLORS[i % len(MODE_COLORS)], label=lab)
        ax.set_xlabel(xlabel)
        ax.set_ylabel(ylabel)
        ax.set_title(title)
        ax.legend(fontsize=8)
        fig.tight_layout()
    return fig


def plot_xy(xs: dict, xlabel, ylabel, title, logy=False, markers=True, hlines=None):
    """Generic line plot: label → (x, y)."""
    with style():
        fig, ax = plt.subplots(figsize=(6.5, 4.2))
        for i, (lab, (x, y)) in enumerate(xs.items()):
            (ax.semilogy if logy else ax.plot)(x, y, "o-" if markers else "-", lw=1.8, ms=5,
                                               color=MODE_COLORS[i % len(MODE_COLORS)], label=lab)
        for yv, lab in (hlines or []):
            ax.axhline(yv, color="0.4", ls="--", lw=0.8)
            ax.text(ax.get_xlim()[1], yv, lab + " ", ha="right", va="bottom", fontsize=8, color="0.3")
        ax.set_xlabel(xlabel)
        ax.set_ylabel(ylabel)
        ax.set_title(title)
        ax.grid(True, which="both", alpha=0.25)
        if len(xs) > 1 or list(xs)[0]:
            ax.legend(fontsize=8)
        fig.tight_layout()
    return fig


# ----------------------------------------------------------------------------- 2D modes

def plot_modes_2d(modes, fields=None, radius: float | None = None, ncols: int | None = None,
                  title="Fiber modes", extent_um: float | None = None):
    """Field maps of 2D modes (diverging colormap), with the core circle drawn."""
    fields = fields if fields is not None else [np.real(m.field) for m in modes]
    k = len(fields)
    ncols = ncols or (k if k <= 5 else 4)
    nrows = int(np.ceil(k / ncols))
    with style():
        fig, axs = plt.subplots(nrows, ncols, figsize=(3.1 * ncols, 3.1 * nrows + 0.4), squeeze=False)
        for i, ax in enumerate(axs.flat):
            if i >= k:
                ax.axis("off")
                continue
            m, f = modes[i], fields[i]
            g = m.grid
            v = np.max(np.abs(f))
            ax.imshow(f, origin="lower", extent=[g.x[0], g.x[-1], g.y[0], g.y[-1]], cmap=FIELD_CMAP,
                      vmin=-v, vmax=v, interpolation="bilinear")
            if radius:
                t = np.linspace(0, 2 * np.pi, 200)
                ax.plot(radius * np.cos(t), radius * np.sin(t), color="k", lw=0.8, ls="--")
            if extent_um:
                ax.set_xlim(-extent_um, extent_um)
                ax.set_ylim(-extent_um, extent_um)
            ax.set_title(f"{m.label}\nn_eff = {np.real(m.neff):.6f}", fontsize=9)
            ax.set_xticks([])
            ax.set_yticks([])
            for sp_ in ax.spines.values():
                sp_.set_visible(False)
        fig.suptitle(title, fontweight="bold")
        fig.tight_layout()
    return fig


def plot_index_2d(profile, grid, title="Index profile"):
    with style():
        fig, ax = plt.subplots(figsize=(4, 3.6))
        n = profile.n(grid)
        im = ax.imshow(n, origin="lower", extent=[grid.x[0], grid.x[-1], grid.y[0], grid.y[-1]], cmap="Blues")
        fig.colorbar(im, ax=ax, label="n")
        ax.set_xlabel("x (µm)")
        ax.set_ylabel("y (µm)")
        ax.set_title(title)
        fig.tight_layout()
    return fig
