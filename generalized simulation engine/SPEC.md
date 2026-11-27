# Physics Setup to Simulation — Spec

Nov 27, 2026 · @Yoni

## Overview

The tool takes a plain-language description of a mechanical system and returns a running, verified simulation. The LLM only describes the geometry; SymPy derives the physics; independent checks catch mistakes before anyone trusts the result.

**Problem.** Going from "a pendulum hanging from a spring on a sliding cart" to an animation takes an hour of algebra, and a sign error anywhere silently produces a plausible-looking but wrong simulation. Asking an LLM to write the Lagrangian directly is faster but unreliable for the same reason: the algebra is where errors hide, and nothing flags them.

**Goals**

- Accept free-text descriptions of classical mechanical systems and produce an interactive simulation.
- Keep the LLM's job to choosing coordinates and writing positions; derive everything else mechanically.
- Run automatic checks (units, energy, limiting cases) on every system, and show the results.
- Show the derived Lagrangian and equations of motion in LaTeX, so the result doubles as a worked solution.
- Export systems to Manim for the YouTube series.
- Measure accuracy against a benchmark of textbook problems.

**Non-goals (v1)**

- Nonholonomic constraints (rolling without slipping in general form), collisions, and contact.
- Rigid bodies in full 3D rotation beyond simple cases (a physical pendulum is in; a spinning top is v2).
- Fluids, fields, relativity, quantum systems.
- Being a general physics engine; this is a derivation-and-verification tool.

## Architecture

The LLM's output stops at a scene description; derivation, simulation, and checking are all deterministic code.

[embedded content: pipeline · description in, verified simulation out\]

A scene that fails validation or a hard check goes back to the LLM once with the error. Only a scene that passes reaches the viewer, where the user makes the final visual confirmation.

## Scene description language

The scene description is the only thing the LLM produces. It is JSON validated by a schema, with every expression a SymPy-parseable string over declared symbols.

| Section | Contents |
| --- | --- |
| parameters | Named constants with units and default values (m1 = 1 kg, L = 0.5 m, k = 20 N/m, g = 9.81 m/s²) |
| coordinates | Generalized coordinates with units, descriptions, and default initial values and velocities |
| bodies | Point masses: name, mass parameter, position as a 2D or 3D vector of expressions in the coordinates |
| rigid\_bodies | (v1 limited) planar bodies: mass, moment of inertia about the center of mass, center-of-mass position, rotation angle expression |
| potentials | Springs (two anchor points, stiffness, rest length), uniform gravity (direction), or a custom potential expression |
| dissipation | (v2) Rayleigh terms such as linear damping on a coordinate |
| drivers | Prescribed motions, such as a pivot oscillating as A·cos(ωt) |
| render | Per-body radius and color; which points to connect with rods or spring coils |

**Example: pendulum on a spring hanging from a sliding cart**

```json
{
  "parameters": {"M": "2 kg", "m": "1 kg", "L0": "0.5 m", "k": "40 N/m", "g": "9.81 m/s^2"},
  "coordinates": {
    "x": {"unit": "m", "desc": "cart position"},
    "r": {"unit": "m", "desc": "spring length"},
    "theta": {"unit": "rad", "desc": "angle from vertical"}
  },
  "bodies": {
    "cart": {"mass": "M", "pos": ["x", "0"]},
    "bob": {"mass": "m", "pos": ["x + r*sin(theta)", "-r*cos(theta)"]}
  },
  "potentials": [
    {"type": "gravity", "g": "g", "direction": [0, -1]},
    {"type": "spring", "a": "cart", "b": "bob", "k": "k", "rest": "L0"}
  ]
}
```

The language deliberately has no field for T, V, or equations of motion. If the LLM wants to express something the schema can't, it must ask or decline rather than smuggle physics into a free-text field.

## LLM layer

The LLM reads the description and emits a scene, a clarifying question, or an out-of-scope notice. Its two real decisions are which generalized coordinates to use and how to write each position in terms of them.

**Prompt contents**

- The schema, enforced through structured output.
- Conventions: y up, angles from the downward vertical, SI units, right-handed axes.
- A handful of worked examples covering pivots, springs, carts, and driven supports.
- A rule to prefer the minimum number of coordinates that captures every degree of freedom, and to state that number explicitly.

**Degrees-of-freedom check.** The model states the expected degrees of freedom with a one-line justification ("cart: 1, spring length: 1, swing angle: 1 → 3"). The engine checks that the Jacobian of all positions with respect to the coordinates has full rank, which catches redundant or missing coordinates.

**Clarifying questions.** Ask instead of guessing when the description leaves something physically meaningful open: whether a rod is rigid or a spring, whether a pendulum swings in a plane or freely in 3D, whether a pulley has mass. Missing numeric values don't need questions; they get sensible defaults the user can change with sliders.

**Retry loop.** Schema errors, unparseable expressions, unknown symbols, or a rank-deficient Jacobian go back to the model once with the error message. A second failure is shown to the user with the error.

**Out of scope.** Anything with collisions, rolling contact, or fluids is declined with a short reason, rather than approximated silently.

## Symbolic engine

SymPy turns the scene into equations of motion with no LLM involvement. Each step is a pure function with its own tests.

1. **Parse.** Declare each coordinate q as a function of t and each parameter as a positive real symbol. Parse every expression with an allow-list of functions (sin, cos, sqrt, exp, and so on).
2. **Kinetic energy.** For each point mass, differentiate its position with respect to t and sum the kinetic terms:

```latex
T = \sum_i \tfrac{1}{2} m_i \, \dot{\mathbf{r}}_i \cdot \dot{\mathbf{r}}_i \; + \; \sum_j \tfrac{1}{2} I_j \, \dot{\phi}_j^{2}
```

3. **Potential energy.** Gravity contributes m g h per body; each spring contributes ½ k (|r\_a − r\_b| − ℓ₀)²; custom potentials are added as given.
4. **Euler–Lagrange equations.** L = T − V, then for each coordinate:

```latex
\frac{d}{dt}\frac{\partial L}{\partial \dot{q}_k} - \frac{\partial L}{\partial q_k} = Q_k
```

Here Q\_k is zero in v1 and comes from the Rayleigh function in v2.

5. **Solve for accelerations.** Write the equations as M(q) q̈ = f(q, q̇, t) and solve the linear system symbolically for small systems, or numerically at each step when the mass matrix is large.
6. **Compile.** Lambdify the first-order system to NumPy functions, plus separate functions for energy and for each body's Cartesian position (used by checks and rendering).

**Outputs shown to the user:** the Lagrangian, the equations of motion, the mass matrix, and any conserved quantities SymPy detects (cyclic coordinates and their conjugate momenta), all rendered in LaTeX.

## Verification layers

Every system runs through four checks, and the UI shows a pass, warn, or fail badge for each. Each check catches a different class of mistake, so passing all four is meaningful even though none proves correctness alone.

| Check | How it works | Catches |
| --- | --- | --- |
| Units | Substitute SymPy unit quantities for parameters and coordinates; every term of T and V must reduce to joules | Missing lengths or masses, angle/length mix-ups in positions |
| Energy | With no driving and no dissipation, simulate for many periods; relative drift in T + V must stay within the integrator's tolerance band | Wrong signs, wrong potentials, errors in the engine itself |
| Limiting cases | Automatic: small-oscillation frequencies from the linearized system around equilibrium; stiff-spring and zero-mass limits where applicable. Optional: user- or LLM-stated expectations ("as k → ∞ this should behave like a simple pendulum") checked numerically | Geometry that is self-consistent but describes the wrong system |
| Visual | Animation plus a fixed snapshot with labeled coordinates and angles; the user confirms it matches their mental picture | Misread descriptions, wrong attachment points, wrong sign conventions |

**Independence matters.** The energy function used by the check is computed from the Cartesian positions directly, not from the derived equations of motion, so a bug in the derivation can't hide itself.

**Driven systems.** When a driver is present, energy isn't conserved. Check instead that the work done by the driver matches the change in energy over the run.

**What a failure does.** A unit or energy failure blocks the result and sends the error back to the LLM layer for one retry. A limiting-case mismatch is shown as a warning, since the stated expectation may itself be wrong.

## Numerical simulation and rendering

Simulation runs in Python with SciPy; rendering runs in the browser with three.js, fed precomputed trajectories, with an optional live mode later.

**Integration**

- Default: `solve_ivp` with DOP853 and tight tolerances (rtol 1e-10, atol 1e-12), dense output for smooth playback.
- Stiff fallback: Radau when the step size collapses (very stiff springs).
- Optional symplectic integrator (velocity Verlet on the Hamiltonian form) for long conservative runs, where its bounded energy error looks better than drift.
- Sample positions at a fixed frame rate for rendering; send energy and coordinates alongside for plots.

**Browser view**

- Bodies as spheres, rods as lines, springs as coils that stretch, pivots and carts as simple shapes.
- Sliders for every parameter and initial condition; changing one re-runs the simulation (the equations stay compiled, so this is fast).
- Side plots: each coordinate over time, total energy, and a phase portrait for a chosen coordinate.
- Trails for chosen bodies, which makes chaotic systems like the double pendulum vivid.
- A panel with the Lagrangian and equations of motion in LaTeX (KaTeX), and the four check badges.

**Manim export.** Generate a Manim scene file from the scene and a trajectory: bodies as Mobjects driven by the precomputed path, with the equations shown alongside. This is the bridge to the YouTube series.

## Evaluation plan

Accuracy is measured on a benchmark of textbook systems by comparing Cartesian trajectories, not equations, since two valid coordinate choices give different-looking but equivalent equations.

**Benchmark set.** About 40 to 60 systems from standard mechanics textbooks (Taylor, Morin, Goldstein), from simple to hard: simple and spherical pendulums, double pendulum, spring pendulum, pendulum on a cart, bead on a rotating hoop, Atwood and double Atwood machines, a pendulum with an oscillating pivot, coupled oscillators, and a few physical pendulums. Each entry has a hand-written reference scene (verified by hand), and 2 to 3 natural-language phrasings of the same system at varying levels of detail.

**Comparison method**

1. Map the reference initial state to Cartesian positions and velocities of each body.
2. Solve for the candidate's generalized coordinates that reproduce that state (a small nonlinear solve).
3. Simulate both over a short horizon (before chaos dominates) and compare body positions.
4. Pass if the maximum position error stays below a tolerance relative to the system's size.

Repeat over several random initial states per system, since a wrong system can match at one state by accident.

**Metrics**

- Pass rate per difficulty tier, per phrasing style, and per model.
- Check effectiveness: of the wrong outputs, how many did the automatic checks flag? Wrong outputs that pass every check are the key failure category to study.
- Clarifying-question rate on deliberately underspecified phrasings.
- Cost and latency per system.

## Tech stack, milestones, open questions

| Layer | Choice |
| --- | --- |
| Backend | Python, FastAPI |
| Symbolic | SymPy (mechanics via its own Lagrange tools or a small custom derivation) |
| Numerics | NumPy, SciPy `solve_ivp` |
| LLM | Claude API with structured output against the scene schema |
| Frontend | React, three.js, KaTeX, a lightweight plotting library |
| Video | Manim Community export |
| Tests | pytest, with the benchmark run as a separate eval job |

**Milestones.** Build from the engine outward, so the deterministic core is trusted before the LLM is added.

1. **Engine.** Scene schema, SymPy derivation, compiled simulation, hand-written scenes for 10 systems with known equations.
2. **Checks.** Units, energy, and small-oscillation checks, each tested by feeding deliberately broken scenes.
3. **Viewer.** three.js renderer, sliders, plots, LaTeX panel.
4. **LLM layer.** Description to scene, retries, clarifying questions.
5. **Benchmark.** Full reference set, trajectory comparison, first metrics report across 2 to 3 models.
6. **Manim export and a first video,** for example "Why the double pendulum is chaotic, derived from one sentence."

**Open questions**

- [ ] Use `sympy.physics.mechanics` or write the derivation directly? Writing it is more transparent and makes a better video; the library handles more cases.
- [ ] How far to go with rigid bodies in v1: planar only, or also axisymmetric bodies like a top?
- [ ] Should the LLM also propose limiting-case expectations, and how much should a mismatch count when it may be the LLM's expectation that's wrong?
- [ ] Is a fully client-side version (Pyodide for SymPy) feasible, so the demo can be hosted for free?
- [ ] What tolerance and horizon make the trajectory comparison fair for chaotic systems?
