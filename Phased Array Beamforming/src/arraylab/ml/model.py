"""A small CNN that maps a covariance image to a spatial spectrum (requires torch).

Architecture: three 3x3 convolutions (2 -> 32 -> 64 -> 64 channels, batch norm, ReLU) over the N x N
covariance image, then two fully connected layers to one logit per grid angle. It is
trained with binary cross-entropy against the soft targets of
:func:`arraylab.ml.dataset.soft_targets`. Data are generated on the fly, so every batch is
fresh and the model cannot memorize a finite training set.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field

import numpy as np
import torch
from torch import nn

from ..geometry import Array
from .dataset import DOAGrid, decode_peaks, features, random_doas, simulate_covariances, soft_targets

__all__ = ["DOACNN", "TrainConfig", "train", "predict"]


class DOACNN(nn.Module):
    """Covariance image (B, 2, N, N) -> logits over the angle grid (B, G)."""

    def __init__(self, n: int, grid_size: int, width: int = 64, hidden: int = 512) -> None:
        super().__init__()
        self.conv = nn.Sequential(
            nn.Conv2d(2, width // 2, 3, padding=1), nn.BatchNorm2d(width // 2), nn.ReLU(),
            nn.Conv2d(width // 2, width, 3, padding=1), nn.BatchNorm2d(width), nn.ReLU(),
            nn.Conv2d(width, width, 3, padding=1), nn.BatchNorm2d(width), nn.ReLU(),
        )
        self.head = nn.Sequential(
            nn.Flatten(), nn.Linear(width * n * n, hidden), nn.ReLU(), nn.Dropout(0.1),
            nn.Linear(hidden, hidden), nn.ReLU(), nn.Linear(hidden, grid_size),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.head(self.conv(x))


@dataclass
class TrainConfig:
    k: int = 2
    L: int = 200
    snr_range: tuple[float, float] = (-10.0, 30.0)
    min_sep: float = 3.0
    steps: int = 3000
    batch: int = 256
    lr: float = 1e-3
    sigma_deg: float = 1.0
    seed: int = 0
    log_every: int = 250
    history: list = field(default_factory=list)


def _batch(arr: Array, cfg: TrainConfig, grid: DOAGrid, rng: np.random.Generator):
    th = random_doas(cfg.batch, cfg.k, grid, cfg.min_sep, rng)
    snr = rng.uniform(*cfg.snr_range, cfg.batch)
    R = simulate_covariances(arr, th, snr, cfg.L, rng=rng)
    return torch.from_numpy(features(R)), torch.from_numpy(soft_targets(th, grid, cfg.sigma_deg))


def train(arr: Array, cfg: TrainConfig = TrainConfig(), grid: DOAGrid = DOAGrid(),
          verbose: bool = True) -> DOACNN:
    """Train on freshly simulated batches with Adam and cosine learning-rate decay."""
    torch.manual_seed(cfg.seed)
    rng = np.random.default_rng(cfg.seed)
    model = DOACNN(arr.n, grid.size)
    opt = torch.optim.Adam(model.parameters(), lr=cfg.lr)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, cfg.steps)
    loss_fn = nn.BCEWithLogitsLoss()
    t0 = time.time()
    model.train()
    for step in range(1, cfg.steps + 1):
        x, y = _batch(arr, cfg, grid, rng)
        opt.zero_grad()
        loss = loss_fn(model(x), y)
        loss.backward()
        opt.step()
        sched.step()
        if step % cfg.log_every == 0 or step == cfg.steps:
            cfg.history.append((step, float(loss.detach())))
            if verbose:
                print(f"  step {step:5d}  loss {float(loss.detach()):.4f}  {time.time() - t0:6.1f} s", flush=True)
    model.eval()
    return model


@torch.no_grad()
def predict(model: DOACNN, R: np.ndarray, k: int, grid: DOAGrid = DOAGrid()) -> np.ndarray:
    """DOA estimates ``(B, k)`` in degrees from covariances ``(B, N, N)``."""
    model.eval()
    p = torch.sigmoid(model(torch.from_numpy(features(R)))).numpy()
    return decode_peaks(p, k, grid)
