"""Learned DOA (CNN) vs MUSIC vs the CRB. Stretch goal; needs ``pip install torch``.

Usage (from the project folder)::

    python validation/ml_study.py            # train (~8 min on 4 CPU cores) and evaluate
    python validation/ml_study.py --steps 300 --trials 50   # quick smoke run

Writes report/figures/ml_doa.pdf, report/generated/ml.tex (macros) and validation/ml_results.json.
The trained weights are cached in validation/cache/doa_cnn.pt (git-ignored).
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np
import torch

import arraylab as al
from arraylab import doa, impairments as im
from arraylab.ml import model as M
from arraylab.ml.dataset import DOAGrid, simulate_covariances
from arraylab.plotting import REFERENCE, SERIES, color, figure, save

ROOT = Path(__file__).resolve().parents[1]
FIG, GEN = ROOT / "report" / "figures", ROOT / "report" / "generated"
CACHE = ROOT / "validation" / "cache"


def music_batch(R: np.ndarray, arr, k: int) -> np.ndarray:
    return np.array([doa.music(None, arr, k, R=r) for r in R])


def rmse(est: np.ndarray, truth) -> float:
    return float(np.sqrt(np.nanmean((est - np.asarray(truth)) ** 2)))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--steps", type=int, default=4000)
    ap.add_argument("--trials", type=int, default=500)
    ap.add_argument("--retrain", action="store_true")
    a = ap.parse_args()
    torch.set_num_threads(max(1, torch.get_num_threads()))
    arr, grid, truth = al.ULA(10, 0.5), DOAGrid(), np.array([-10.0, 12.0])
    CACHE.mkdir(parents=True, exist_ok=True)
    FIG.mkdir(parents=True, exist_ok=True)
    GEN.mkdir(parents=True, exist_ok=True)
    wpath = CACHE / f"doa_cnn_{a.steps}.pt"
    cfg = M.TrainConfig(steps=a.steps, log_every=max(1, a.steps // 10))
    t0 = time.time()
    if wpath.exists() and not a.retrain:
        net = M.DOACNN(arr.n, grid.size)
        net.load_state_dict(torch.load(wpath))
        net.eval()
        prev = ROOT / "validation" / "ml_results.json"
        train_s = float("nan")
        if prev.exists():  # keep the training time measured when these weights were trained
            old = json.loads(prev.read_text())
            if old.get("steps") == a.steps:
                train_s = old.get("train_seconds", float("nan"))
    else:
        net = M.train(arr, cfg, grid)
        torch.save(net.state_dict(), wpath)
        train_s = time.time() - t0
    n_params = sum(p.numel() for p in net.parameters())

    # 1) RMSE vs SNR on identical data for both estimators
    snrs = np.array([-10, -5, 0, 5, 10, 15, 20, 30])
    rng = np.random.default_rng(123)
    r_cnn, r_mu, crb = [], [], []
    for s in snrs:
        R = simulate_covariances(arr, np.tile(truth, (a.trials, 1)), s, rng=rng)
        r_cnn.append(rmse(M.predict(net, R, 2, grid), truth))
        r_mu.append(rmse(music_batch(R, arr, 2), truth))
        crb.append(float(np.sqrt(np.mean(doa.crb_rmse_deg(doa.crb_det(arr, truth, s, 200)) ** 2))))

    # 2) robustness to (unmodelled) mutual coupling at 20 dB
    cs = [0.0, 0.1, 0.2, 0.3]
    c_cnn, c_mu = [], []
    for c in cs:
        C = im.coupling_matrix(arr.n, [c * np.exp(0.8j), 0.3 * c])
        R = simulate_covariances(arr, np.tile(truth, (a.trials // 2, 1)), 20, coupling=C, rng=rng)
        c_cnn.append(rmse(M.predict(net, R, 2, grid), truth))
        c_mu.append(rmse(music_batch(R, arr, 2), truth))

    # 3) random-angle generalization (the training distribution) at 10 dB
    from arraylab.ml.dataset import random_doas
    th = random_doas(a.trials, 2, grid, 3.0, rng)
    R = simulate_covariances(arr, th, 10, rng=rng)
    gen_cnn = float(np.sqrt(np.nanmean((M.predict(net, R, 2, grid) - th) ** 2)))
    gen_mu = float(np.sqrt(np.nanmean((np.array([doa.music(None, arr, 2, R=r) for r in R]) - th) ** 2)))

    # 4) runtime per estimate
    R = simulate_covariances(arr, np.tile(truth, (1000, 1)), 10, rng=rng)
    t = time.perf_counter(); M.predict(net, R, 2, grid); t_cnn_batch = (time.perf_counter() - t) / 1000
    t = time.perf_counter()
    for r in R[:20]:
        M.predict(net, r[None], 2, grid)
    t_cnn_single = (time.perf_counter() - t) / 20
    t = time.perf_counter(); music_batch(R[:200], arr, 2); t_mu = (time.perf_counter() - t) / 200
    t = time.perf_counter()
    for r in R[:200]:
        doa.root_music(None, arr, 2, R=r)
    t_root = (time.perf_counter() - t) / 200

    res = dict(steps=a.steps, train_seconds=train_s, n_params=n_params, trials=a.trials,
               snr_db=snrs.tolist(), rmse_cnn=r_cnn, rmse_music=r_mu, crb=crb,
               coupling=cs, coupling_rmse_cnn=c_cnn, coupling_rmse_music=c_mu,
               random_angles_rmse_cnn=gen_cnn, random_angles_rmse_music=gen_mu,
               ms_cnn_batched=1e3 * t_cnn_batch, ms_cnn_single=1e3 * t_cnn_single,
               ms_music=1e3 * t_mu, ms_root_music=1e3 * t_root, loss_history=cfg.history)
    (ROOT / "validation" / "ml_results.json").write_text(json.dumps(res, indent=1))

    fig, (a1, a2) = figure(2, 1, width=7.0, height=2.8)
    a1.semilogy(snrs, r_cnn, marker="o", color=SERIES[4], label="neural network (learned)")
    a1.semilogy(snrs, r_mu, marker="^", color=color("MUSIC"), label="MUSIC")
    a1.semilogy(snrs, crb, color=REFERENCE, label="Cramér–Rao bound")
    a1.set_xlabel("signal-to-noise ratio (dB)"); a1.set_ylabel("rms angle error (deg)"); a1.set_title("Angle error vs SNR (10 elements)")
    a1.legend(fontsize=7)
    a2.semilogy(cs, c_cnn, marker="o", color=SERIES[4], label="neural network (learned)")
    a2.semilogy(cs, c_mu, marker="^", color=color("MUSIC"), label="MUSIC")
    a2.set_xlabel("coupling to nearest neighbour (not modelled)"); a2.set_ylabel("rms angle error (deg)")
    a2.set_title("Robustness to coupling (SNR 20 dB)"); a2.legend(fontsize=7)
    save(fig, FIG / "ml_doa.pdf")

    i20, i0, im10 = list(snrs).index(20), list(snrs).index(0), list(snrs).index(-10)
    mac = {"MLsteps": f"{a.steps:d}", "MLparams": f"{n_params / 1e6:.1f}",
           "MLtrain": f"{train_s / 60:.0f}" if np.isfinite(train_s) else "--",
           "MLcnnTwenty": f"{r_cnn[i20]:.3f}", "MLmuTwenty": f"{r_mu[i20]:.4f}", "MLcrbTwenty": f"{crb[i20]:.4f}",
           "MLcnnZero": f"{r_cnn[i0]:.3f}", "MLmuZero": f"{r_mu[i0]:.3f}",
           "MLcnnMten": f"{r_cnn[im10]:.2f}", "MLmuMten": f"{r_mu[im10]:.2f}", "MLcrbMten": f"{crb[im10]:.2f}",
           "MLcplCnn": f"{c_cnn[-1]:.3f}", "MLcplMu": f"{c_mu[-1]:.3f}",
           "MLgenCnn": f"{gen_cnn:.3f}", "MLgenMu": f"{gen_mu:.3f}",
           "MLmsBatch": f"{1e3 * t_cnn_batch:.3f}", "MLmsSingle": f"{1e3 * t_cnn_single:.2f}",
           "MLmsMusic": f"{1e3 * t_mu:.2f}", "MLmsRoot": f"{1e3 * t_root:.2f}"}
    (GEN / "ml.tex").write_text("% generated by validation/ml_study.py - do not edit\n" + "".join(
        f"\\newcommand{{\\{k}}}{{{v}}}\n" for k, v in mac.items()))
    print(json.dumps({k: v for k, v in res.items() if k != "loss_history"}, indent=1))


if __name__ == "__main__":
    main()
