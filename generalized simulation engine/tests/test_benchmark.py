import json
from pathlib import Path

import pytest

from benchmark.compare import compare
from benchmark.run import load_cases, report
from gse.pipeline import build_model, load_scene

CASES = {c["name"]: c for c in load_cases()}


@pytest.mark.parametrize("name", ["simple_pendulum", "double_pendulum", "coupled_oscillators", "atwood"])
def test_alternate_coordinates_match(name):
    case = CASES[name]
    ref = build_model(load_scene(name))
    for alt in case["alternates"]:
        res = compare(ref, build_model(alt["scene"]), n_states=2, horizon=case["horizon"])
        assert res.passed, (alt["note"], res.reason)


@pytest.mark.parametrize("name", ["simple_pendulum", "double_pendulum", "coupled_oscillators", "pendulum_on_cart"])
def test_wrong_scenes_do_not_match(name):
    case = CASES[name]
    ref = build_model(load_scene(name))
    for w in case["wrong"]:
        res = compare(ref, build_model(w["scene"]), n_states=2, horizon=case["horizon"])
        assert not res.passed, w["note"]


def test_body_mismatch_reported():
    res = compare(build_model(load_scene("simple_pendulum")), build_model(load_scene("double_pendulum")))
    assert not res.passed and "do not correspond" in res.reason


def test_cases_are_well_formed():
    for c in CASES.values():
        assert c["phrasings"], c["name"]
        for ph in c["phrasings"]:
            assert ph["expect"] in ("scene", "question", "decline", "any")
        if c["reference"]:
            assert (Path(__file__).parent.parent / "scenes" / f"{c['reference']}.json").exists()


def test_report_renders():
    class A:
        states = 2
    rows = [{"model": "m", "case": "c", "tier": 1, "style": "terse", "outcome": "mismatch", "correct": False,
             "flagged_by": [], "reason": "diverge", "cost_usd": 0.01, "latency_s": 2.0, "attempts": 1},
            {"model": "m", "case": "d", "tier": 2, "style": "underspecified", "outcome": "question", "correct": True,
             "cost_usd": 0.01, "latency_s": 1.0, "attempts": 1}]
    md = report(rows, [], A())
    assert "Check effectiveness" in md and "passed every check" in md
