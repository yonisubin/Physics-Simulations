# Verilog-to-Gates Visualizer — Project Spec

Nov 29, 2026 · @Yoni

## Overview

A browser-based tool that takes synthesizable Verilog and draws it as a clean, clickable gate-level schematic, then simulates it with realistic gate delays so users can see signals propagate, find the critical path, and watch glitches happen.

**Audience.** Students learning digital logic, people preparing for hardware interviews, and hobbyists building CPUs. It is also a portfolio piece that demonstrates compilers, graph algorithms, and EE fundamentals in one project.

**Goals**

- Accept a defined subset of Verilog-2005 and produce a correct gate-level netlist.
- Lay out the netlist as a readable schematic: signals flow left to right, few wire crossings, right-angle wires.
- Simulate interactively: toggle inputs, step the clock, see each wire's value.
- Model propagation delay per gate and show the critical path and maximum clock frequency.
- Visualize hazards (glitches) caused by unequal path delays.
- Link source and schematic both ways: click a line of Verilog to highlight its gates, and vice versa.
- Run fully in the browser with no server.

**Non-goals (v1)**

- Full SystemVerilog or the complete Verilog-2005 standard.
- Logic optimization competitive with Yosys or ABC; the output should be correct and readable, not minimal.
- Analog effects, transistor-level views, or place-and-route for real FPGAs and ASICs.
- Testbench execution (`initial` blocks, `$display`, delays like `#5`).

## Prior art and differentiation

The pieces exist separately; no single tool combines a readable gate schematic, delay-aware simulation, and glitch visualization with source linking. That combination is the project's reason to exist.

| Tool | What it does | What it lacks for this purpose |
| --- | --- | --- |
| Yosys | Open-source synthesis; turns Verilog into gate netlists | No interactive view; output is optimized and hard to map back to source |
| netlistsvg | Draws a Yosys JSON netlist as SVG | Static image; no simulation or timing |
| DigitalJS | Browser simulator for Yosys-synthesized circuits | Zero-delay logic; shows higher-level cells, not timing or glitches |
| Logisim Evolution | Hand-drawn circuit editor and simulator | Does not start from Verilog |
| ELK.js | General graph layout library | Not circuit-aware; a useful baseline to compare against |

This project writes its own front end, synthesis, and layout (the learning and resume value), and uses Yosys and Icarus Verilog only as reference oracles in testing.

## Supported Verilog subset

Version 1 accepts a synthesizable subset of Verilog-2005 that covers typical teaching circuits and a small RISC-V CPU. Anything outside it is rejected with a clear error pointing at the line, never silently ignored.

| Construct | v1 | Notes |
| --- | --- | --- |
| `module`, ports, `input`/`output`/`wire`/`reg` | Yes | ANSI and non-ANSI port styles |
| Vectors `[N:0]`, bit and part selects, concatenation, replication | Yes | Constant indices only |
| `parameter`, `localparam` | Yes | Resolved at elaboration |
| Continuous `assign` | Yes |  |
| Operators: `& \| ^ ~`, reductions, `== != < >`, `+ -`, `?:`, shifts by constant | Yes | Lowered to gates |
| Shifts by a variable, `*` | Later (v2) | Barrel shifter and array multiplier lowering |
| `always @(*)` with `if`/`case` | Yes | Must assign every output on every path, or it errors (no inferred latches in v1) |
| `always @(posedge clk)` with nonblocking `<=` | Yes | D flip-flops; synchronous reset |
| Asynchronous reset `@(posedge clk or posedge rst)` | Yes | Flip-flop with async clear/preset |
| Module instantiation, named and positional | Yes | Hierarchy kept for collapsible views |
| `generate`/`for` loops | Later (v2) |  |
| Memories `reg [7:0] mem [0:255]` | Later (v2) | Drawn as a black-box RAM block, not gates |
| `initial`, `#delay`, `$display`, `task`, `function` | No | Testbench constructs, out of scope |
| Tri-state `z`, `inout` | No |  |

## System architecture

The tool is a compiler pipeline that ends in a gate netlist; three independent consumers read that netlist to draw, simulate, and time the circuit. Every stage runs client-side.

&#91;embedded content: pipeline · 4 compile stages, 3 consumers of the netlist\]

Source spans travel with every gate, which is what lets the interface link a click on the schematic back to the exact line of Verilog.

**Tech stack**

- TypeScript for the compiler, layout, and timing; the simulator runs in a Web Worker.
- Vite for builds; CodeMirror 6 for the editor; plain SVG and Canvas 2D for drawing (no heavy graphics framework).
- Vitest for unit tests; Icarus Verilog and Yosys in CI as reference oracles.
- Static hosting (GitHub Pages or Cloudflare Pages); no backend.

## Parser and elaboration

A hand-written recursive-descent parser produces an AST with source locations on every node; elaboration then flattens parameters and widths into a typed, hierarchical design ready for synthesis.

**Lexer**

- Tokens: identifiers, keywords, sized literals (`4'b1010`, `8'hFF`, `'d12`), operators, comments.
- Every token carries `{line, col, offset}` so errors and source-to-gate links are exact.
- `` `define `` and `` `include `` handled by a small preprocessor pass; other directives are rejected.

**Parser**

- Recursive descent for declarations and statements; precedence climbing for expressions, using the Verilog operator precedence table.
- Error recovery: on a syntax error, skip to the next `;` or `end` and keep going, so one typo reports once rather than fifty times.

**Elaboration**

1. Build the module table; pick the top module (user-selected, or the one nobody instantiates).
2. Substitute parameters and evaluate constant expressions.
3. Infer and check widths using Verilog's context-determined rules; warn on truncation or implicit extension.
4. Resolve every identifier to a declaration; error on undeclared names (no implicit wires).
5. Check drivers: each bit has exactly one driver; multiple drivers or undriven outputs are errors.
6. Classify each `always` block as combinational or sequential from its sensitivity list.

Output: an elaborated design where every signal has a fixed width and every statement is tagged with its source span.

## Gate-level synthesis

Synthesis lowers the elaborated design to a netlist of a small, fixed gate library, bit by bit, keeping a link from every gate back to the Verilog that produced it. Readability beats minimality: the circuit should look like what a textbook would draw.

**Gate library**

| Primitive | Inputs | Default delay (ps) |
| --- | --- | --- |
| NOT | 1 | 15 |
| BUF | 1 | 20 |
| AND2, OR2 | 2 | 30 |
| NAND2, NOR2 | 2 | 20 |
| XOR2, XNOR2 | 2 | 45 |
| MUX2 | 3 | 40 |
| DFF (clk, d, optional async reset) | 2–3 | clk-to-q 50, setup 30, hold 10 |
| CONST0, CONST1 | 0 | 0 |

Delays are illustrative values, editable in settings and loadable from a JSON file.

**Lowering rules**

- Bitwise operators: one gate per bit.
- Reductions (`&a`, `^a`): balanced trees, so depth is log2 of width.
- `+`/`-`: ripple-carry chain of full adders by default; a setting switches to carry-lookahead so users can compare critical paths.
- Comparisons: equality as XNOR per bit plus an AND tree; magnitude via subtraction's borrow.
- `?:` and `if`/`case` in `always @(*)`: MUX2 trees per output bit; `case` on one select signal can become a decoder plus AND-OR.
- `always @(posedge clk)`: one DFF per assigned bit; the next-state logic is lowered like `always @(*)`.
- Light cleanup only: constant propagation, removing double inversions, and deleting gates whose outputs drive nothing.

**Netlist IR**

- `Cell { id, type, inputs: NetId[], output: NetId, srcSpan, hierPath }`
- `Net { id, name, width index, driver: CellId, sinks: CellId[] }`
- Hierarchy kept as groups so a module instance can be collapsed into a single box.
- Exported as JSON, close to Yosys's JSON netlist format so the two can be compared directly.

## Layout and wire routing

Layout uses the Sugiyama layered method adapted for circuits: inputs on the left, outputs on the right, gates in columns by logic depth, and right-angle wires routed in the channels between columns. This is the hardest and most visible part of the project.

**Pipeline**

1. **Break cycles.** Feedback only passes through flip-flops in v1, so cut every DFF's Q-to-logic edge and draw it as a feedback wire looping back.
2. **Assign layers.** Longest-path layering from inputs, then pull gates right toward their consumers to shorten wires; outputs share the last layer.
3. **Insert dummy nodes** where an edge spans more than one layer, so long wires are routed through channels rather than across gates.
4. **Minimize crossings.** Barycenter ordering with alternating left-to-right and right-to-left sweeps, followed by adjacent-swap refinement. Port order on each gate is fixed (A above B), which is a constraint generic graph tools ignore.
5. **Assign coordinates.** Brandes–Köpf style placement to straighten long wires, with gate height scaled to input count.
6. **Route wires.** In each channel, assign each net a vertical track so tracks do not overlap; draw a dot at fan-out junctions and a hop or gap where wires cross.

**Readability features**

- Buses: a 32-bit signal drawn as one thick wire with a width label until expanded.
- Hierarchy: a module instance shows as a labeled box; click to expand it in place.
- Fan-out limit: a net driving more than about 8 gates is drawn as a named label at each sink instead of a wire.
- Stable layout: small edits to the Verilog should not reshuffle the whole drawing, so the previous order seeds the next layout.

**Quality metrics** (shown in a debug panel and tracked in tests): wire crossings, total wire length, bends per net, and layout time. ELK.js's layered algorithm on the same netlist is the baseline to beat on crossings.

**Performance target:** under 200 ms for 1,000 gates and under 2 s for 10,000 gates in a desktop browser; larger designs open collapsed by module.

## Simulation

The simulator is event-driven with per-gate delays, so the same engine powers ordinary click-and-see logic, timing animation, and glitch detection. A zero-delay mode is available for fast functional checks.

**Engine**

- Signal values: four-state `0`, `1`, `X` (unknown), `Z` (reserved, unused in v1). All flip-flops start at `X` until reset, which teaches why reset matters.
- Event queue: a priority queue of `(time_ps, net, newValue)`. When a gate's input changes, re-evaluate it and schedule its output change at `now + delay`.
- Delay model: inertial by default (a pulse shorter than the gate delay is swallowed), with a transport option that lets every pulse through.
- Flip-flops sample `D` on the rising clock edge and update `Q` after clock-to-Q delay. Setup and hold violations are flagged on the waveform.

**Interaction**

- Click an input pin to toggle it; type a value into a bus input in hex or decimal.
- Clock controls: single step, run at N Hz, pause.
- Playback speed: slow motion down to about 1 ps of circuit time per 50 ms of real time, so propagation through a ripple-carry adder is visible gate by gate.
- Wire colors: green for 1, dark gray for 0, red for X; a brief pulse animation when a wire changes.
- Test vectors: load a CSV of input values per cycle and expected outputs; mismatches are highlighted.

**Performance target:** 1 million gate evaluations per second in a Web Worker, enough to run a small RISC-V core at a few kHz of simulated clock.

## Timing analysis and glitches

Static timing analysis finds the slowest path between flip-flops and reports the maximum clock frequency; the glitch view shows, in simulation, the false pulses that unequal path delays create. This is the project's main EE contribution.

**Static timing analysis**

- Timing graph: nodes are pins; edges are gate delays. Paths start at primary inputs and DFF outputs, and end at primary outputs and DFF inputs.
- Forward pass computes the latest arrival time at each pin; backward pass computes the required time; slack is required minus arrival.
- Reports: critical path highlighted in orange on the schematic, a path table (start, end, delay, slack), and the resulting clock limit:

```latex
f_{max} = \frac{1}{t_{clk \to q} + t_{logic,max} + t_{setup}}
```

- Hold check on the shortest paths, so users see both setup and hold violations.
- Optional wire-delay estimate proportional to fan-out, explained as a simplification of real RC delay.

**What-if experiments** (good demo and video material)

- Switch the adder from ripple-carry to carry-lookahead and watch the critical path and maximum frequency change.
- Edit one gate's delay and watch the critical path move.
- Add a pipeline register and see the maximum frequency rise while latency grows by one cycle.

**Glitch visualization**

- During simulation, record every net that changes more than once within one input change, before settling.
- Mark those nets with a flash and list them in a hazard panel with the two reconverging paths that caused the glitch.
- Classic built-in example: `y = (a & b) | (~a & c)` with `b = c = 1`; toggling `a` produces a brief 0 because the inverter adds delay on one path. The panel suggests the consensus term `b & c` that removes it.
- Waveform view: a timing diagram under the schematic, zoomable to picoseconds, with glitches shaded.

## User interface

A single-page web app with three linked panes: code editor on the left, schematic in the center, waveforms along the bottom. Everything selected in one pane highlights in the others.

- **Editor:** CodeMirror 6 with Verilog syntax highlighting; errors underlined inline; the schematic rebuilds 300 ms after typing stops.
- **Schematic canvas:** SVG for up to about 2,000 gates, switching to Canvas 2D above that; pan, zoom, fit-to-screen; standard ANSI gate symbols with an IEC rectangular option.
- **Two-way linking:** hover a gate to see its source line; select Verilog text to highlight the gates it produced; click a wire to see its name, width, current value, and arrival time.
- **Hierarchy tree:** module instances in a side list; expand or collapse each one.
- **Panels:** timing report, hazard list, layout metrics, settings (gate delays, adder style, symbols, theme).
- **Examples menu:** full adder, 4-bit ripple adder, multiplexer, 7-segment decoder, counter, traffic-light FSM, hazard demo, small ALU.
- **Sharing:** the Verilog source is compressed into the URL hash so a link reproduces the exact circuit; export schematic as SVG or PNG and netlist as JSON.
- **Teaching mode:** step through synthesis one statement at a time, showing the gates each line adds.

## Testing and validation

Correctness is proven by comparing against established tools, not by eyeballing drawings: every synthesized circuit must behave identically to the same Verilog run through Icarus Verilog and Yosys.

- **Unit tests:** lexer, parser (golden AST snapshots), width inference, each lowering rule.
- **Equivalence by simulation:** for each test design, run random input vectors through this tool's zero-delay simulator and through Icarus Verilog; outputs must match cycle for cycle. Exhaustive testing for designs with 16 or fewer input bits.
- **Formal equivalence:** export the netlist back to structural Verilog and check it against the source with Yosys `equiv_*` passes in CI.
- **Timing checks:** hand-calculated critical paths for small circuits (ripple adder of 1, 4, 8 bits) as fixed expected values; delay of an N-bit ripple adder must grow linearly in N, a lookahead adder roughly logarithmically.
- **Glitch checks:** the known hazard examples must report the glitch; adding the consensus term must clear it.
- **Layout regression:** crossing counts and wire lengths recorded per test design; CI fails if any gets more than 10% worse.
- **Fuzzing:** randomly generated expressions within the supported subset, checked by the equivalence harness.
- **Real-world test:** your own RV32I CPU must synthesize, lay out, and run a small program correctly.

## Milestones

Six milestones, each ending in something demoable; M3 is the first point worth showing publicly, and M5 is the portfolio-ready version. Effort figures are rough part-time estimates.

1. **M1 — Front end (about 3 weeks).** Lexer, parser, and elaboration for the v1 subset with clear error messages.
   - Exit: all example designs parse; golden AST tests pass; bad input reports the right line.
2. **M2 — Synthesis and functional simulation (about 3 weeks).** Gate library, lowering rules, netlist JSON, zero-delay simulator.
   - Exit: Icarus equivalence harness passes on every example, including a 4-bit counter and an 8-bit ALU.
3. **M3 — First schematic (about 4 weeks).** Layered layout, crossing minimization, orthogonal routing, clickable inputs.
   - Exit: a full adder and 4-bit ripple adder draw cleanly; crossings within 20% of ELK.js on the test set.
4. **M4 — Timing and glitches (about 3 weeks).** Event-driven simulator with delays, static timing analysis, critical path, hazard panel, waveform view.
   - Exit: hand-calculated critical paths match; the ripple versus lookahead demo works; the hazard example flags and clears.
5. **M5 — Polish and launch (about 3 weeks).** Two-way source linking, hierarchy collapse, examples menu, shareable links, SVG export, README with screenshots, and a demo video.
   - Exit: deployed publicly; a newcomer can go from a pasted module to a simulated circuit in under a minute.
6. **M6 — Stretch: your CPU (open-ended).** Variable shifts, `generate`, memories as blocks, performance work, then load your RV32I core and run a program.
   - Exit: the CPU's critical path is reported and its maximum frequency shown.

The M4 timing and glitch demos are natural episodes for your YouTube series, and the M6 CPU run is the strongest single resume screenshot.

## Risks and open questions

The biggest risk is layout quality: a correct circuit that looks like spaghetti defeats the purpose. It gets its own milestone and measurable targets.

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Layouts of real designs are unreadable | High | Collapse by module by default; bus bundling; benchmark against ELK.js; ship with ELK as a fallback |
| Verilog semantics edge cases (widths, signedness) | Medium | Narrow v1 subset; equivalence testing against Icarus on every commit |
| Scope creep toward a full synthesis tool | Medium | Non-goals list; v2 features only after M5 ships |
| Simulation too slow for the CPU demo | Medium | Web Worker, typed arrays for net values, levelized zero-delay mode |
| Delay numbers mistaken for real silicon data | Low | Label them as illustrative; allow loading a library file |

**Open questions**

- [ ] Language: TypeScript throughout, or a Rust core compiled to WebAssembly for the simulator?
- [ ] Should signed arithmetic (`signed`, `>>>`) be in v1 or v2?
- [ ] Show latches as errors only, or support them in v2 with a warning?
- [ ] Is a desktop-only UI acceptable for v1, or does it need to work on tablets for classroom use?
- [ ] Open-source license: MIT, or GPL to match Yosys?
