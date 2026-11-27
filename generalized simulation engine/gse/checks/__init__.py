"""Verification layers. Each check returns a CheckResult with a badge status."""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Literal

Status = Literal["pass", "warn", "fail", "skip", "pending"]


@dataclass
class CheckResult:
    name: str
    status: Status
    summary: str
    details: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return asdict(self)


BLOCKING = {"units", "energy", "rank"}


def blocking_failures(results: dict[str, "CheckResult"]) -> list["CheckResult"]:
    return [r for k, r in results.items() if k in BLOCKING and r.status == "fail"]
