"""Devices (milestones 4–6): V10, V12–V15, plus io round-trips."""

import numpy as np
import pytest

from wglab import io
from wglab import validation as V
from wglab import studies


def test_v10_cn_vs_ssf():
    c = V.v10_cn_vs_ssf()
    assert c.passed, c.row()


def test_v12_coupler_lc():
    c = V.v12_coupler_lc()
    assert c.passed, c.row()


@pytest.mark.slow
@pytest.mark.parametrize("check", [V.v13_gap_dependence, V.v14_mmi, V.v15_bend_loss])
def test_slow_validation(check):
    c = check()
    assert c.passed, c.row()


def test_coupler_transfers_most_power():
    s = studies.coupler_study(2.0, steps_per_lc=100)
    i = np.argmin(np.abs(s["z"] - s["Lc_pred"]))
    assert s["P2"][i] > 0.9 and s["P1"][i] < 0.1


def test_mismatched_coupler_never_fully_transfers():
    """Guides of different width are not phase matched (BACKGROUND.md §8)."""
    import warnings

    from wglab.bpm import propagate
    from wglab.analysis import transfer_curve
    from wglab.grid import Grid1D
    from wglab.modesolver import solve_modes_1d
    from wglab.reference import coupler

    dc = coupler(2.0, width2=3.0)
    g = Grid1D.from_spacing(-30, 30, 0.1)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        launch = solve_modes_1d(dc.guide(0), g, 1.55)[0]
    r = propagate(dc, g, 1.55, launch.field, 1500.0, 2.0, sample_every=5)
    _, _, P2 = transfer_curve(r, (-30, 0), (0, 30))
    assert P2.max() < 0.6


def test_y_branch_loss_grows_with_angle():
    small = studies.y_branch_study(0.5, dz=1.0)
    big = studies.y_branch_study(3.0, dz=1.0)
    assert small["excess_loss_db"] < big["excess_loss_db"]
    assert small["imbalance_db"] < 0.01


def test_io_roundtrip(tmp_path):
    s = studies.coupler_study(4.0, steps_per_lc=50, n_lc=0.5, sample_every=10)
    p = io.save_propagation(tmp_path / "c", s["result"], extra_meta={"Lc_pred": s["Lc_pred"]})
    arrays, meta = io.load(p)
    assert arrays["fields"].shape == s["result"].fields.shape
    assert meta["Lc_pred"] == pytest.approx(s["Lc_pred"])
    assert meta["profile"]["type"] == "DirectionalCoupler"
    assert "wglab_version" in meta and meta["wavelength"] == 1.55


def test_gallery_builds_without_data(tmp_path):
    from wglab.gallery import build

    p = build(tmp_path)
    html = p.read_text()
    assert html.startswith("<!doctype html>") and "Light tunnelling between two guides" in html
    for placeholder in ("__DATA__", "__ENGINE__", "__UI__", "__FIGS__", "__ANIMS__", "__VERSION__"):
        assert placeholder not in html
    assert "class Propagator" in html  # the live engine is inlined


def test_cli_list(capsys):
    from wglab.__main__ import main

    main(["list"])
    out = capsys.readouterr().out
    assert "coupler" in out and "04_directional_coupler.py" in out
