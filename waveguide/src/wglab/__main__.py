"""Command line: ``python -m wglab <command>`` (or just ``wglab <command>``).

    demo [names...]   run the example scripts (all by default), build the
                      gallery and print the validation summary
    validate          run the V1–V15 validation suite and print the table
    gallery           build the interactive page (output/gallery/index.html)
    open              build it and open it in your browser
    list              list the available demos
"""

from __future__ import annotations

import argparse
import importlib.util
import sys
import time
import warnings
from pathlib import Path

EXAMPLES = {
    "slab": "01_slab_modes.py",
    "fiber": "02_fiber_lp_modes.py",
    "propagation": "03_mode_propagation.py",
    "coupler": "04_directional_coupler.py",
    "mmi": "05_mmi_splitter.py",
    "ybranch": "06_y_branch.py",
    "bend": "07_bend_loss.py",
}


def examples_dir() -> Path:
    here = Path(__file__).resolve()
    for p in (here.parents[2] / "examples", Path.cwd() / "examples"):
        if p.is_dir():
            return p
    sys.exit("could not find the examples/ folder; run from the waveguide/ directory "
             "(the package is meant to be installed with `pip install -e .`)")


def run_example(name: str, outdir: str) -> float:
    path = examples_dir() / EXAMPLES[name]
    spec = importlib.util.spec_from_file_location(f"wglab_example_{name}", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    t = time.perf_counter()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        mod.main(outdir)
    return time.perf_counter() - t


def cmd_demo(args) -> None:
    names = args.names or list(EXAMPLES)
    bad = [n for n in names if n not in EXAMPLES]
    if bad:
        sys.exit(f"unknown demo(s): {', '.join(bad)}. Choose from: {', '.join(EXAMPLES)}")
    for n in names:
        print(f"\n=== {n} ({EXAMPLES[n]}) " + "=" * 40)
        dt = run_example(n, args.out)
        print(f"--- {n} finished in {dt:.1f} s")
    from .gallery import build

    path = build(args.out)
    print(f"\nFigures:    {Path(args.out) / 'figures'}")
    print(f"Animations: {Path(args.out) / 'animations'}")
    print(f"Gallery:    {path}  (open it in a browser)")
    if not args.no_validate and not args.names:
        print()
        cmd_validate(args)


def cmd_validate(args) -> None:
    from .validation import FAST, ALL, markdown_table, run_all

    checks = run_all(FAST if getattr(args, "fast", False) else ALL)
    if getattr(args, "markdown", None):
        Path(args.markdown).write_text(markdown_table(checks) + "\n")
        print(f"markdown table written to {args.markdown}")
    if not all(c.passed for c in checks):
        sys.exit(1)


def cmd_gallery(args) -> None:
    from .gallery import build

    print(build(args.out, standalone=args.standalone, path=args.path))


def cmd_open(args) -> None:
    import webbrowser

    from .gallery import build

    path = build(args.out).resolve()
    print(f"opening {path}")
    webbrowser.open(path.as_uri())


def cmd_list(args) -> None:
    for k, v in EXAMPLES.items():
        print(f"  {k:<12} examples/{v}")


def main(argv=None) -> None:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--out", default="output", help="output folder (default: ./output)")
    p = argparse.ArgumentParser(prog="wglab", description="Waveguide Lab: mode solver + beam propagation")
    sub = p.add_subparsers(dest="cmd", required=True)
    d = sub.add_parser("demo", help="run demos, build the gallery, validate", parents=[common])
    d.add_argument("names", nargs="*", help=f"subset of: {', '.join(EXAMPLES)}")
    d.add_argument("--no-validate", action="store_true", help="skip the validation table")
    d.set_defaults(func=cmd_demo)
    v = sub.add_parser("validate", help="run the V1–V15 validation suite", parents=[common])
    v.add_argument("--fast", action="store_true", help="only the quick checks")
    v.add_argument("--markdown", metavar="FILE", help="also write the table as markdown")
    v.set_defaults(func=cmd_validate)
    gp = sub.add_parser("gallery", help="build the interactive page", parents=[common])
    gp.add_argument("--standalone", action="store_true", help="no links to output figures (shareable single file)")
    gp.add_argument("--path", help="where to write the page (default: OUT/gallery/index.html)")
    gp.set_defaults(func=cmd_gallery)
    sub.add_parser("open", help="build the interactive page and open it in a browser",
                   parents=[common]).set_defaults(func=cmd_open)
    sub.add_parser("list", help="list demos", parents=[common]).set_defaults(func=cmd_list)
    args = p.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
