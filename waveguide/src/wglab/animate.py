"""Animations (GIF via Pillow, MP4 via ffmpeg when available).

Each function writes a file and returns its path. File type follows the
extension: ``.gif`` (always works, embeds in READMEs and the HTML gallery) or
``.mp4`` (needs ffmpeg on the PATH).
"""

from __future__ import annotations

import shutil
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from matplotlib.animation import FFMpegWriter, FuncAnimation, PillowWriter
from matplotlib.patches import Rectangle

from . import analytic as an
from .viz import CORE_COLOR, FIELD_CMAP, INTENSITY_CMAP, MODE_COLORS, OUTLINE_COLOR, style


def has_ffmpeg() -> bool:
    return shutil.which("ffmpeg") is not None


def _write(anim: FuncAnimation, path, fps: int, dpi: int) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.suffix.lower() == ".mp4":
        if not has_ffmpeg():
            path = path.with_suffix(".gif")
        else:
            anim.save(path, writer=FFMpegWriter(fps=fps, bitrate=2400), dpi=dpi)
            plt.close(anim._fig)
            return path
    anim.save(path, writer=PillowWriter(fps=fps), dpi=dpi)
    plt.close(anim._fig)
    return path


def animate_propagation(result, path, title: str = "", regions: dict | None = None, frames: int = 90,
                        fps: int = 18, xlim=None, dpi: int = 80, log: bool = False, z_unit: str = "µm"):
    """Light travelling through a structure.

    Top: the |A(x, z)|² map is revealed as the light advances. Bottom left: the
    transverse intensity at the current plane over the waveguide cores. Bottom
    right (if ``regions`` = {label: (xmin, xmax)}): power in each region.
    """
    zs = 1e-3 if z_unit == "mm" else 1.0
    I = np.abs(result.fields) ** 2
    I = I / I.max()
    x, z = result.x, result.z
    if xlim is None:
        xlim = (x[0], x[-1])
    sel = (x >= xlim[0]) & (x <= xlim[1])
    frame_idx = np.unique(np.linspace(0, len(z) - 1, frames).astype(int))
    core = result.core if result.core is not None else np.zeros_like(I, dtype=bool)

    with style():
        fig = plt.figure(figsize=(9, 5.4))
        gs = fig.add_gridspec(2, 3 if regions else 2, height_ratios=[1.25, 1])
        ax_map = fig.add_subplot(gs[0, :])
        ax_cut = fig.add_subplot(gs[1, :2])
        ax_bar = fig.add_subplot(gs[1, 2]) if regions else None

        ext = [z[0] * zs, z[-1] * zs, x[0], x[-1]]
        if log:
            from matplotlib.colors import LogNorm
            ax_map.imshow(np.clip(I.T, 1e-4, 1), origin="lower", aspect="auto", extent=ext,
                          cmap=INTENSITY_CMAP, norm=LogNorm(1e-4, 1), interpolation="bilinear")
        else:
            ax_map.imshow(I.T, origin="lower", aspect="auto", extent=ext, cmap=INTENSITY_CMAP, vmin=0, vmax=1,
                          interpolation="bilinear")
        if core.any() and not core.all():
            ax_map.contour(z * zs, x, core.T.astype(float), levels=[0.5], colors=OUTLINE_COLOR,
                           linewidths=0.6, alpha=0.7)
        cover = Rectangle((z[0] * zs, x[0]), (z[-1] - z[0]) * zs, x[-1] - x[0], color="black", alpha=0.82, lw=0)
        ax_map.add_patch(cover)
        vline = ax_map.axvline(z[0] * zs, color="white", lw=1)
        ax_map.set_ylim(*xlim)
        ax_map.set_xlabel(f"z ({z_unit})")
        ax_map.set_ylabel("x (µm)")
        ax_map.set_title(title)

        cut_max = I[:, sel].max() * 1.1
        core_fill = ax_cut.fill_between(x[sel], 0, core[0, sel] * cut_max, color=CORE_COLOR, step="mid", lw=0)
        (line,) = ax_cut.plot(x[sel], I[0, sel], color="#d62728", lw=2)
        ax_cut.set_xlim(*xlim)
        ax_cut.set_ylim(0, cut_max)
        ax_cut.set_xlabel("x (µm)")
        ax_cut.set_ylabel("|A|²")
        ztxt = ax_cut.text(0.02, 0.9, "", transform=ax_cut.transAxes, fontsize=9)

        bars = None
        if regions:
            labels = list(regions)
            dx = x[1] - x[0]
            P = np.array([[I[i, (x >= a) & (x <= b)].sum() * dx for (a, b) in regions.values()] for i in range(len(z))])
            P = P / (I[0].sum() * dx)
            bars = ax_bar.bar(labels, P[0], color=MODE_COLORS[: len(labels)])
            ax_bar.set_ylim(0, 1.05)
            ax_bar.set_ylabel("power fraction")
        fig.tight_layout()

        def update(k):
            nonlocal core_fill
            i = frame_idx[k]
            zc = z[i] * zs
            cover.set_x(zc)
            cover.set_width(max(z[-1] * zs - zc, 0))
            vline.set_xdata([zc, zc])
            line.set_ydata(I[i, sel])
            core_fill.remove()
            core_fill = ax_cut.fill_between(x[sel], 0, core[i, sel] * cut_max, color=CORE_COLOR, step="mid", zorder=0, lw=0)
            ztxt.set_text(f"z = {z[i] * zs:.3g} {z_unit}")
            if bars is not None:
                for b, h in zip(bars, P[i]):
                    b.set_height(h)
            return []

        anim = FuncAnimation(fig, update, frames=len(frame_idx), blit=False)
    return _write(anim, path, fps, dpi)


def animate_modes_vs_width(path, n_core=1.46, n_clad=1.45, wavelength=1.55, widths=None, fps=15, dpi=80):
    """Guided modes appearing one by one as a slab gets wider (analytic).

    Drawn as bound states in a 'potential well': each mode sits at its n_eff.
    """
    widths = np.linspace(1.0, 20.0, 90) if widths is None else widths
    x = np.linspace(-16, 16, 801)
    dn = n_core - n_clad
    with style():
        fig, ax = plt.subplots(figsize=(7.5, 4.6))
        ax.set_xlim(x[0], x[-1])
        ax.set_ylim(n_clad - 0.1 * dn, n_core + 0.15 * dn)
        ax.set_xlabel("x (µm)")
        ax.set_ylabel("index / n_eff")
        well = [ax.fill_between(x, n_clad - 0.1 * dn, n_clad, color=CORE_COLOR)]
        lines = [ax.plot([], [], color=MODE_COLORS[i % 8], lw=2)[0] for i in range(10)]
        levels = [ax.plot([], [], color=MODE_COLORS[i % 8], lw=0.6, ls=":")[0] for i in range(10)]
        title = ax.set_title("")
        fig.tight_layout()

        def update(k):
            d = widths[k]
            well[0].remove()
            n = np.where(np.abs(x) <= d / 2, n_core, n_clad)
            well[0] = ax.fill_between(x, n_clad - 0.1 * dn, n, color=CORE_COLOR, step="mid", zorder=0, lw=0)
            ne = an.slab_te_neff(d, n_core, n_clad, wavelength)
            V = an.v_number_slab(d, n_core, n_clad, wavelength)
            for i, (ln, lv) in enumerate(zip(lines, levels)):
                if i < len(ne):
                    f = an.slab_te_field(i, d, n_core, n_clad, wavelength, x)
                    ln.set_data(x, ne[i] + 0.11 * dn * f / np.abs(f).max())
                    lv.set_data([x[0], x[-1]], [ne[i], ne[i]])
                else:
                    ln.set_data([], [])
                    lv.set_data([], [])
            title.set_text(f"slab width d = {d:4.1f} µm   V = {V:4.2f}   guided modes: {len(ne)}")
            return []

        anim = FuncAnimation(fig, update, frames=len(widths), blit=False)
    return _write(anim, path, fps, dpi)


def animate_carrier_wave(mode, path, z_window: float = 12.0, frames: int = 24, fps: int = 16, dpi: int = 70):
    """Re[ψ(x) e^{i(βz − ωt)}]: the phase fronts of a guided mode sliding along
    the guide, with the evanescent tails visible in the cladding."""
    g = mode.grid
    x = g.x
    sel = np.abs(x) <= max(8.0, 3 * np.sqrt(np.sum(x ** 2 * np.abs(mode.field) ** 2) * g.dx))
    z = np.linspace(0, z_window, 240)
    psi = np.real(mode.field)[sel][::2]
    with style():
        fig, ax = plt.subplots(figsize=(8, 3.2))
        field0 = np.real(psi[:, None] * np.exp(1j * mode.beta * z[None, :]))
        v = np.abs(psi).max()
        im = ax.imshow(field0, origin="lower", aspect="auto", extent=[z[0], z[-1], x[sel][0], x[sel][-1]],  # noqa: E501
                       cmap=FIELD_CMAP, vmin=-v, vmax=v, interpolation="bilinear")
        ax.set_xlabel("z (µm)")
        ax.set_ylabel("x (µm)")
        ax.set_title(f"{mode.label}: wave crests travel at the phase velocity c/n_eff (n_eff = {np.real(mode.neff):.4f})")
        fig.tight_layout()

        def update(k):
            ph = 2 * np.pi * k / frames
            im.set_data(np.real(psi[:, None] * np.exp(1j * (mode.beta * z[None, :] - ph))))
            return [im]

        anim = FuncAnimation(fig, update, frames=frames, blit=False)
    return _write(anim, path, fps, dpi)


def animate_supermode_beating(even, odd, Lc: float, path, frames: int = 80, fps: int = 16, dpi: int = 80,
                              profile_n=None):
    """Beats between the even and odd supermodes (BACKGROUND.md §8).

    Light launched in one guide = (even + odd)/√2. As z grows the odd mode slips
    behind in phase by (β_e − β_o) z; after L_c it is half a cycle behind and the
    sum sits in the other guide.
    """
    x = even.grid.x
    e, o = np.real(even.field), np.real(odd.field)
    zs = np.linspace(0, 2 * Lc, frames)
    dbeta = np.pi / Lc
    with style():
        fig, (a1, a2) = plt.subplots(2, 1, figsize=(7.5, 5.2), sharex=True)
        if profile_n is not None:
            for a in (a1, a2):
                t = a.twinx()
                t.fill_between(x, profile_n.min(), profile_n, color=CORE_COLOR, step="mid", lw=0)
                t.set_ylim(profile_n.min(), profile_n.max())
                t.set_yticks([])
                t.spines["right"].set_visible(False)
                a.set_zorder(t.get_zorder() + 1)
                a.patch.set_visible(False)
        v = max(np.abs(e).max(), np.abs(o).max())
        (le,) = a1.plot(x, e / np.sqrt(2), color=MODE_COLORS[0], lw=2, label="even supermode")
        (lo,) = a1.plot(x, o / np.sqrt(2), color=MODE_COLORS[1], lw=2, label="odd supermode (phase slipping behind)")
        a1.set_ylim(-v, v)
        a1.legend(fontsize=8, loc="upper right")
        a1.set_ylabel("field")
        I0 = np.abs((e + o) / np.sqrt(2)) ** 2
        (li,) = a2.plot(x, I0, color="k", lw=2)
        a2.set_ylim(0, I0.max() * 1.15)
        a2.set_ylabel("|even + odd|²")
        a2.set_xlabel("x (µm)")
        a2.set_xlim(x[0] * 0.5, x[-1] * 0.5)
        ttl = a1.set_title("", fontsize=10)
        fig.tight_layout()
        fig.subplots_adjust(top=0.92)

        def update(k):
            zz = zs[k]
            ph = np.exp(-1j * dbeta * zz)
            tot = (e + o * ph) / np.sqrt(2)
            lo.set_ydata(np.real(o * ph) / np.sqrt(2))
            li.set_ydata(np.abs(tot) ** 2)
            ttl.set_text(f"z = {zz:6.0f} µm = {zz / Lc:4.2f} L_c    relative phase Δβ z = {dbeta * zz / np.pi:4.2f} π")
            return []

        anim = FuncAnimation(fig, update, frames=frames, blit=False)
    return _write(anim, path, fps, dpi)
