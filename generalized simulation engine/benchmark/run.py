"""Benchmark: natural-language phrasings -> scenes, scored by trajectory comparison.

    python -m benchmark.run --reference-only            # validate the comparison method (no API calls)
    python -m benchmark.run --models claude-opus-5-5 claude-sonnet-5-5 claude-haiku-5-5

Writes a Markdown report and a JSON file to benchmark/reports/.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent))

from benchmark.compare import compare  # noqa: E402
from gse.pipeline import SceneError, build_model, load_scene  # noqa: E402

CASES = ROOT / "cases"


def load_cases(names=None):
    out = []
    for p in sorted(CASES.glob("*.json")):
        c = json.loads(p.read_text())
        if names and c["name"] not in names:
            continue
        out.append(c)
    return out


def reference_model(case):
    return build_model(load_scene(case["reference"]))


def run_reference(cases, n_states):
    rows = []
    for case in cases:
        if not case["reference"]:
            continue
        ref = reference_model(case)
        trials = [("self", "reference vs itself", load_scene(case["reference"]), True)]
        trials += [("alternate", a["note"], a["scene"], True) for a in case.get("alternates", [])]
        trials += [("wrong", w["note"], w["scene"], False) for w in case.get("wrong", [])]
        for kind, note, scene, should_pass in trials:
            t0 = time.monotonic()
            try:
                cand = build_model(scene)
                res = compare(ref, cand, n_states=n_states, horizon=case["horizon"])
                passed, err, reason = res.passed, res.max_rel_error, res.reason
                flagged = [k for k, v in cand.checks.items() if v.status in ("fail", "warn")]
            except SceneError as exc:
                passed, err, reason, flagged = False, float("inf"), str(exc), ["scene"]
            rows.append({"case": case["name"], "kind": kind, "note": note, "passed": passed,
                         "expected": should_pass, "correct": passed == should_pass,
                         "max_rel_error": err, "reason": reason, "flagged_by": flagged,
                         "seconds": round(time.monotonic() - t0, 2)})
            mark = "ok " if passed == should_pass else "BAD"
            print(f"[{mark}] {case['name']:24s} {kind:9s} pass={passed!s:5s} err={err:.1e}  {note}", flush=True)
    return rows


def run_models(cases, models, n_states):
    from gse.llm import describe_system

    rows = []
    for model in models:
        for case in cases:
            ref = reference_model(case) if case["reference"] else None
            for ph in case["phrasings"]:
                row = {"model": model, "case": case["name"], "tier": case["tier"], "style": ph["style"],
                       "expect": ph["expect"], "text": ph["text"]}
                try:
                    res = describe_system(ph["text"], model=model)
                except Exception as exc:  # noqa: BLE001 - one failure must not end the run
                    row.update(outcome="api_error", error=str(exc), correct=False)
                    rows.append(row)
                    print(f"[ERR] {model} {case['name']} {ph['style']}: {exc}", flush=True)
                    continue
                row.update(kind=res.kind, attempts=res.attempts, cost_usd=res.cost_usd,
                           latency_s=res.latency_s, usage=res.usage, error=res.error)
                if res.kind == "question":
                    row["outcome"] = "question"
                    row["question"] = res.question
                    row["correct"] = ph["expect"] in ("any", "question")
                elif res.kind == "decline":
                    row["outcome"] = "decline"
                    row["correct"] = ph["expect"] == "decline"
                elif ph["expect"] == "decline":
                    row["outcome"] = "should_have_declined"
                    row["correct"] = False
                else:
                    # A scene (verified or not): compare its trajectories with the reference.
                    cand = res.model
                    if cand is None and res.scene is not None:
                        try:
                            cand = build_model(res.scene)
                        except SceneError:
                            cand = None
                    flagged = []
                    if cand is not None:
                        flagged = [k for k, v in cand.checks.items() if v.status in ("fail", "warn")]
                    if res.kind == "error":
                        flagged.append("rejected")
                    if cand is None or ref is None:
                        row.update(outcome="invalid_scene", correct=False, flagged_by=flagged or ["scene"])
                    else:
                        cmp = compare(ref, cand, n_states=n_states, horizon=case["horizon"])
                        row.update(outcome="match" if cmp.passed else "mismatch", correct=cmp.passed,
                                   max_rel_error=cmp.max_rel_error, reason=cmp.reason, flagged_by=flagged)
                rows.append(row)
                print(f"[{'ok ' if row['correct'] else 'BAD'}] {model} {case['name']:22s} {ph['style']:14s} "
                      f"{row['outcome']:20s} ${row.get('cost_usd', 0):.4f} {row.get('latency_s', 0):.1f}s", flush=True)
    return rows


def _rate(rows):
    return f"{sum(r['correct'] for r in rows)}/{len(rows)}" if rows else "-"


def report(rows, reference_rows, args) -> str:
    lines = ["# Benchmark report", "", f"Generated {time.strftime('%Y-%m-%d %H:%M')}; "
             f"{args.states} random states per comparison.", ""]
    if reference_rows:
        lines += ["## Comparison method (reference-only)", "",
                  "Each reference scene is compared with itself, with hand-written alternates that use different "
                  "coordinates (should match) and with deliberately wrong scenes (should not match).", "",
                  "| Case | Trial | Note | Matched | Expected | Max rel. error |", "|---|---|---|---|---|---|"]
        for r in reference_rows:
            lines.append(f"| {r['case']} | {r['kind']} | {r['note']} | {r['passed']} | {r['expected']} | {r['max_rel_error']:.1e} |")
        ok = sum(r["correct"] for r in reference_rows)
        lines += ["", f"**{ok}/{len(reference_rows)} trials behaved as expected.**", ""]
    if rows:
        by = defaultdict(list)
        for r in rows:
            by[("model", r["model"])].append(r)
            by[("tier", r["tier"])].append(r)
            by[("style", r["style"])].append(r)
            by[("model-tier", f"{r['model']} / tier {r['tier']}")].append(r)
        lines += ["## Pass rates", ""]
        for key in ("model", "tier", "style", "model-tier"):
            lines += [f"| {key} | correct |", "|---|---|"]
            for (k, v), rs in sorted(by.items(), key=lambda x: str(x[0][1])):
                if k == key:
                    lines.append(f"| {v} | {_rate(rs)} |")
            lines.append("")
        wrong = [r for r in rows if r.get("outcome") in ("mismatch", "invalid_scene")]
        flagged = [r for r in wrong if r.get("flagged_by")]
        lines += ["## Check effectiveness", "",
                  f"Of {len(wrong)} wrong scene(s), {len(flagged)} were flagged by at least one automatic check.", ""]
        silent = [r for r in wrong if not r.get("flagged_by")]
        if silent:
            lines += ["Wrong outputs that passed every check (the key failure category):", ""]
            lines += [f"- {r['model']} · {r['case']} · {r['style']}: {r.get('reason', '')}" for r in silent]
            lines.append("")
        under = [r for r in rows if r["style"] == "underspecified"]
        lines += ["## Clarifying questions", "",
                  f"Questions asked on underspecified phrasings: {sum(r.get('outcome') == 'question' for r in under)}/{len(under)}", ""]
        lines += ["## Cost and latency", "", "| model | mean cost ($) | mean latency (s) | mean attempts |", "|---|---|---|---|"]
        for (k, v), rs in sorted(by.items(), key=lambda x: str(x[0][1])):
            if k == "model":
                ok = [r for r in rs if "cost_usd" in r]
                if ok:
                    lines.append(f"| {v} | {sum(r['cost_usd'] for r in ok) / len(ok):.4f} | "
                                 f"{sum(r['latency_s'] for r in ok) / len(ok):.1f} | "
                                 f"{sum(r['attempts'] for r in ok) / len(ok):.2f} |")
        lines.append("")
    return "\n".join(lines)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--models", nargs="*", default=[])
    ap.add_argument("--cases", nargs="*", default=None)
    ap.add_argument("--states", type=int, default=4)
    ap.add_argument("--reference-only", action="store_true")
    ap.add_argument("--out", default=str(ROOT / "reports"))
    args = ap.parse_args(argv)
    cases = load_cases(args.cases)
    ref_rows = run_reference(cases, args.states)
    rows = [] if args.reference_only else run_models(cases, args.models or ["claude-opus-5-5"], args.states)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    (out / f"report-{stamp}.md").write_text(report(rows, ref_rows, args))
    (out / f"results-{stamp}.json").write_text(json.dumps({"reference": ref_rows, "llm": rows}, indent=2, default=str))
    print(f"\nreport written to {out / f'report-{stamp}.md'}")
    bad = [r for r in ref_rows if not r["correct"]]
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
