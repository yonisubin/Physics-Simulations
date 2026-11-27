# Generalized simulation engine

Describe a mechanical system in plain language and get back a running, verified simulation.
The LLM only describes the geometry (generalized coordinates and positions); SymPy derives
the physics; independent checks catch mistakes before anyone trusts the result.
See [SPEC.md](SPEC.md) for the full design.

```
description ──LLM──▶ scene JSON ──SymPy──▶ L, EOMs ──SciPy──▶ trajectory ──▶ checks ──▶ viewer
                       ▲                                                      │
                       └─────────── one retry with the error ◀────────────────┘
```

## Quick start

```bash
cd "generalized simulation engine"
pip install -e ".[dev]"              # sympy, numpy, scipy, fastapi, pydantic, anthropic, pytest
(cd frontend && npm install && npm run build)
uvicorn gse.server:app --port 8000   # open http://localhost:8000
```

Pick a reference scene from the menu, or type a description (this needs `ANTHROPIC_API_KEY`
or an `ant auth login` profile). For frontend development, run `npm run dev` in `frontend/`;
it proxies `/api` to port 8000.

From Python:

```python
from gse.pipeline import build_model, load_scene

model = build_model(load_scene("cart_spring_pendulum"))
print({k: v.status for k, v in model.checks.items()})   # units, rank, limits, energy, visual
print(model.latex["equations"])
traj = model.run(params={"k": 80}, q0={"theta": 0.6}, duration=10)
```

## Layout

| Path | What it does |
| --- | --- |
| `gse/schema.py` | Scene description language (Pydantic). There is no field for T, V or EOMs. |
| `gse/units.py` | Quantity parsing (`"9.81 m/s^2"`) and dimensional analysis over (M, L, T) |
| `gse/parse.py` | Safe expression parsing: allow-listed functions, declared symbols only |
| `gse/derive.py` | Positions → T, V → L → Euler–Lagrange → `M(q) q̈ = f`; cyclic coordinates; LaTeX |
| `gse/compile.py` | Lambdified dynamics, plus energy from Cartesian velocities (independent of the EOMs) |
| `gse/simulate.py` | DOP853 (rtol 1e-10, atol 1e-12), Radau fallback for stiff systems, symplectic implicit midpoint |
| `gse/checks/` | Units, energy, degrees of freedom (Jacobian rank), limiting cases |
| `gse/pipeline.py` | Scene → verified `Model`; frame payloads for the viewer |
| `gse/llm.py` | Claude: description → scene / clarifying question / decline, with one retry |
| `gse/manim_export.py` | Standalone Manim Community scene file driven by the trajectory |
| `gse/server.py` | FastAPI: `/api/scenes`, `/api/model`, `/api/simulate`, `/api/describe`, `/api/manim` |
| `frontend/` | React + three.js + KaTeX + uPlot viewer |
| `scenes/` | 13 hand-written reference scenes |
| `benchmark/` | Trajectory-based evaluation harness and cases |

## Scene description

The spec's example (pendulum on a spring hanging from a sliding cart) is in
`scenes/cart_spring_pendulum.json`. Beyond the spec's sections (`parameters`, `coordinates`, `bodies`,
`rigid_bodies`, `potentials`, `dissipation`, `drivers`, `render`), a scene can have:

- `points`: fixed massless anchors, usable as spring ends and in render links (`origin` always exists).
- `dof`: the stated count of degrees of freedom and a one-line justification, checked against the coordinates.
- `expectations`: stated limiting-case results, either a small-oscillation `frequency` (optionally with
  parameter overrides such as `{"k": 1e9}`) or the `acceleration` of a coordinate at the initial state.
- `coordinates.<q>.positive`: marks a quantity such as a spring length as positive, which keeps
  `sqrt(r^2)` from turning into `|r|`.

Drivers are prescribed motions: positions may depend on `t`, and a `drivers` entry names a moving point
for springs and rendering. Dissipation (linear damping on a coordinate, or linear drag on a body) is
implemented early. The spec lists it for v2.

## Checks

| Check | Implementation | Blocks? |
| --- | --- | --- |
| Units | Dimensional analysis of every position, mass, inertia, spring constant and rest length, and every T and V term (must be joules) | yes |
| Energy | Long run (about 30 slowest periods, 5–40 s). `E = T + V` is computed from Cartesian velocities; its change must equal the work done by dissipation. When positions depend on `t`, the Jacobi integral `h` must balance the driver's work instead. Pass < 1e-6 relative error. | yes |
| Degrees of freedom | Rank of the Jacobian of all body positions and angles at random states; must equal the number of coordinates and the stated DOF | yes |
| Limiting cases | Equilibrium search and normal modes; automatic stiff-spring limit (slow modes must converge as k → ∞); stated expectations | warning only |
| Visual | Animation plus a labelled snapshot; the user confirms in the viewer | user |

Each check is tested with deliberately broken scenes in `tests/test_checks.py`. Examples: a missing length
in a position (units), a 2% error injected into the compiled EOMs (energy), a redundant coordinate (rank),
and gravity pointing up (limits). Gravity pointing up passes units and energy but fails the stated
frequency, which is exactly the class of error the limiting-case check exists for.

## LLM layer

`gse/llm.py` uses the Anthropic Python SDK with `claude-opus-5-5` by default (override with `GSE_MODEL`;
effort with `GSE_EFFORT`, default `high`). Claude answers by calling one of three tools:
`emit_scene`, `ask_clarification` or `decline_out_of_scope`. The tool schema is the scene schema.
The system prompt carries the conventions (SI, y up, angles from the downward vertical) and five worked
examples taken from `scenes/`. It is cached with prompt caching. A scene that fails validation or a
blocking check goes back once as an error `tool_result`.

**Refusal fallback:** for models that support it, requests set the `server-side-fallback-2026-07-01`
beta with `fallbacks: "default"`. If the safety classifier declines a request, the API retries it on a
fallback model inside the same call. Remove the `betas`/`fallbacks` arguments in `_call` to turn this off.

## Benchmark

```bash
python -m benchmark.run --reference-only                    # no API calls
python -m benchmark.run --models claude-opus-5-5 claude-sonnet-5-5 claude-haiku-5-5
```

Each case in `benchmark/cases/` names a reference scene and lists 1–3 phrasings (terse, detailed,
underspecified, out of scope). The cases also include hand-written *alternate* scenes, which use
different coordinates and must match, and *wrong* scenes, which must not. Candidates are compared by
Cartesian trajectories:

1. Map a random reference state to body positions and velocities.
2. Solve for the candidate's state by least squares.
3. Simulate both over a short horizon.
4. Compare positions relative to the system's size (tolerance 1e-3).

This repeats over several random states. Reports go to `benchmark/reports/` and include pass rates per
model, tier and phrasing style; check effectiveness (and the wrong outputs no check flagged); the
clarifying-question rate; and cost and latency.

The reference-only run currently passes all 23 trials. Alternates match to about 1e-10, and every wrong
scene is rejected. While the cases were being written, two "wrong" scenes (a bob drawn above the pivot,
and a sign flip in the lower bob's height) turned out to be reparametrizations of the correct system.
The comparison correctly matched them, and they were replaced with genuinely wrong systems.

The set has 13 reference systems and 2 out-of-scope probes, short of the spec's target of 40–60
systems, and no LLM run has been made yet (it needs an API key).

## Manim export

The viewer's **Manim export** button, or `POST /api/manim`, returns a Python file. Render it with
`manim -pqh file.py GeneratedScene`. The output is checked to compile in the tests. It has not been
rendered here because Manim (Cairo, LaTeX) could not be installed in the development container.

## Tests

```bash
pytest            # about 100 tests, ~45 s
```

## Open questions from the spec: decisions taken

- **`sympy.physics.mechanics` or a custom derivation?** Custom (`gse/derive.py`): explicit chain rule,
  ~250 lines, every step visible and easy to show in a video.
- **Rigid bodies in v1:** planar only (mass, moment of inertia about the center of mass, angle expression).
- **LLM-proposed limiting cases:** supported through `expectations`. A mismatch is a warning, since the
  expectation may be wrong.
- **Pyodide / client-side:** not attempted.
- **Chaotic systems in the benchmark:** short horizons (2 s for the double pendulum) at tight integrator
  tolerances. Comparison errors are about 1e-10 there, far below the 1e-3 tolerance.
