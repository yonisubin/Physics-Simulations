# Verilog → Gates

A browser-based tool that turns synthesizable Verilog into a clean, clickable gate-level
schematic, then simulates it with realistic gate delays so you can watch signals propagate,
find the critical path and see glitches happen. Everything runs client-side; there is no server.

![4-bit ripple adder with its critical path, timing report and waveforms](docs/screenshots/ripple4.png)

The full design is in [`docs/SPEC.md`](docs/SPEC.md).

## What it does

- **Compiler front end.** Preprocessor (`` `define ``, `` `ifdef ``, `` `include ``), lexer with
  exact line/column spans, recursive-descent parser with precedence climbing and error recovery,
  and elaboration (parameters, `$clog2`, generate loops, width checks, per-bit driver checks).
  Anything outside the supported subset is rejected with a message on the right line.
- **Gate-level synthesis** to a fixed library (NOT, BUF, AND2, OR2, NAND2, NOR2, XOR2, XNOR2, MUX2,
  DFF with optional async clear/preset, constants, and RAM blocks). Every gate keeps a link to the
  Verilog that produced it and to its module instance.
- **Schematic layout** designed for circuits: inputs on the left, outputs on the right, gates in
  columns, right-angle wires routed in channels, junction dots, hops at crossings, buses drawn as
  one thick wire, module instances as boxes you can expand, clocks and high fan-out nets as labels.
- **Simulation**: event-driven with per-gate delays (inertial or transport), four-state values,
  flip-flops that start at X until reset, setup/hold checks, slow-motion playback down to 1 ps per
  50 ms. A zero-delay levelized simulator is used for fast functional checks.
- **Static timing analysis**: critical path, path table with slack, hold checks, and
  f<sub>max</sub> = 1 / (t<sub>clk→q</sub> + t<sub>logic,max</sub> + t<sub>setup</sub>).
- **Glitch visualization**: nets that change more than once per input change flash red, are shaded
  in the waveform, and are listed with the two reconverging paths and, for two-level logic, the
  consensus term that removes the hazard.
- **Consolidation levels**: a *Detail* slider redraws the schematic at one of six levels, each
  built from whole groups of the level below:

  | Level | Draws |
  | --- | --- |
  | 0 Gates | 2-input gates |
  | 1 Cells | half/full adders, comparator carry cells, carry-lookahead PG cells and network, N:1 mux trees, case decoders, AND-OR (sum of products), wide AND/OR/XOR gates up to a chosen fan-in |
  | 2 Operators | word-level adders, subtractors, multipliers, comparators, shifters, bus-wide gates, `if`/`case` bus muxes, multi-bit registers |
  | 3 Statements | one block per `assign` / `always`, with pins named by signal |
  | 4 Stages | connected combinational logic between registers merged into one stage |
  | 5 Modules | every module instance as a box |

  Any part can be at a different level from the rest: double-click a block to open it one level,
  or select a gate or block and pick any of its levels from the breadcrumb in the Info tab
  (gate → full adder → 8-bit adder → statement → stage → module). Drawing only: simulation, timing
  and exported netlists always use the individual gates.
- **Two-way linking**: select Verilog to highlight its gates; hover or click a gate to see its line.
- **Teaching mode** steps through synthesis one statement at a time.
- **Sharing and export**: the source is compressed into the URL hash; export SVG, PNG, Yosys-style
  JSON netlist, or structural Verilog.

## The RV32I example (milestone 6)

`src/examples/rv32i.v` is a single-cycle RISC-V core (integer ALU, branches, JAL/JALR, LUI/AUIPC,
LW/SW; no byte/halfword memory ops, FENCE, ECALL or CSRs) written in the supported subset, with a
3-read-port register file and a data memory drawn as RAM blocks. It synthesizes to about 2,850
gates, runs its ROM program (sum of 1..10, then shifts and compares) in both simulators, matches
Icarus Verilog cycle for cycle, is formally equivalent to its source under Yosys, and reports its
critical path (PC → instruction ROM → immediate mux → ALU adder → register-file write) and a maximum
frequency of about 310 MHz with ripple-carry adders (higher with carry-lookahead).

![RV32I core running its program](docs/screenshots/rv32i.png)

| The 8-bit ALU at level 3 (Statements): 192 gates drawn as two blocks |
| --- |
| ![ALU at the Statements level](docs/screenshots/levels-3.png) |

| Hazard demo | Traffic-light FSM (dark theme) |
| --- | --- |
| ![Static-1 hazard with consensus suggestion](docs/screenshots/hazard.png) | ![Traffic light FSM](docs/screenshots/traffic-dark.png) |

## Running it

```sh
cd "verilog to gates"
npm install
npm run dev        # http://localhost:5173
npm test           # unit, oracle, layout and timing tests
npm run build      # static site in dist/ (deploy to any static host)
npm run bench      # layout and simulation speed against the spec targets
```

The oracle tests use [Icarus Verilog](https://steveicarus.github.io/iverilog/) and
[Yosys](https://yosyshq.net/yosys/) when they are installed (`apt-get install iverilog yosys`) and
are skipped otherwise. CI installs both.

## Supported Verilog

Verilog-2005 subset: `module` with ANSI or non-ANSI ports; `input`/`output`/`wire`/`reg`/`integer`;
vectors, constant bit and part selects, `[i +: w]`, concatenation and replication; `parameter`,
`localparam` and `#(...)` overrides; continuous `assign`; all bitwise, reduction, logical,
relational, equality, arithmetic (`+ - *`, `/` and `%` by powers of two) and shift operators
(constant or variable); `?:`; `always @(*)` with `if`/`case`/`casez`/`casex` and constant-bound
`for` loops; `always @(posedge clk)` with synchronous or asynchronous reset; module instantiation
(named or positional); `generate` `for`/`if`; memories `reg [w] m [0:d]` (drawn as RAM blocks).

Rejected with a clear error: `initial`, `#` delays, `$display` and other system tasks, `function`,
`task`, tri-state and `inout`, `signed`/`>>>`, inferred latches, combinational loops, multiple
drivers, undeclared names.

## How it works

```
source ─► preprocess/lex ─► parse (AST) ─► elaborate ─► synthesize ─► gate netlist
                                                                       ├─► layout ─► SVG / Canvas
                                                                       ├─► event-driven simulation (Web Worker)
                                                                       └─► static timing analysis
```

| Folder | Contents |
| --- | --- |
| `src/frontend` | lexer + preprocessor, AST, parser |
| `src/elab` | elaboration, constant evaluation, width rules |
| `src/synth` | gate library, netlist IR and builder, lowering, adders (ripple and Kogge–Stone lookahead), exporters |
| `src/layout` | view graph (buses, boxes, labels), Sugiyama layout, routing, metrics, ELK.js baseline |
| `src/sim` | zero-delay and event-driven simulators, glitch analysis, worker, CSV test vectors |
| `src/timing` | static timing analysis |
| `src/ui` | editor, schematic, waveform, panels |
| `tests` | Vitest suites, Icarus/Yosys oracle harness, layout baseline |

**Layout.** Flip-flops on a feedback loop are cut so the next-state logic sits to their left and
register bits line up in a column; layers come from longest-path layering balanced to shorten
wires; fan-out from one pin shares a single trunk; node order comes from barycenter sweeps with
restarts, commutative-input swapping and adjacent-swap refinement; y coordinates come from
weighted isotonic regression per layer (which straightens long wires); vertical tracks in each
channel are ordered by minimizing pairwise crossings. Small edits re-use the previous order so
the drawing does not reshuffle.

## Validation

- Every example is checked against **Icarus Verilog** cycle by cycle (exhaustively for designs with
  ≤16 input bits, random vectors otherwise), with both adder styles.
- The exported netlist is proven equivalent to the source with **Yosys** `equiv_make/equiv_simple/equiv_induct`.
- **Fuzzing** compares random expressions over the supported operators with Icarus.
- **Timing** tests check hand-calculated critical paths (full adder 105 ps, 4-bit ripple 285 ps,
  8-bit 525 ps), linear growth for ripple-carry and roughly logarithmic growth for lookahead.
- **Glitch** tests check that the classic hazard is reported and that adding the consensus term clears it.
- **Layout** tests check orthogonal wiring and pin attachment, and fail if crossings or wire length
  get more than 10% worse than `tests/layout-baseline.json`. On the example set our layout has about
  20% fewer crossings in total than ELK.js layered on the same graphs.

## Notes and limits

- Gate delays are illustrative values, not silicon data. Edit them in Settings, per gate, or load a
  JSON library (see "Save as JSON" for the format).
- With the default inertial delays, a pulse shorter than a gate's delay is swallowed (as in the
  hazard demo, where the OR gate filters the 15 ps dip). The hazard panel still reports it and says
  it was filtered; switch to transport delays to see it on the wire.
- Performance (`npm run bench`, Node on the build machine): layout takes about 100–350 ms for
  ~700–950 gates and about 2.0 s for ~8,500 gates. These are wide multiplier/ALU designs that create
  10–15 dummy nodes per gate, and they land slightly over the spec's 200 ms per 1,000 gates and 2 s
  per 10,000 gates. The event-driven simulator does about 1.6 M gate evaluations/s (target 1 M),
  about 7,600 RV32I clock cycles per second; the zero-delay simulator does about 100 M/s. Large
  designs open collapsed by module, and the canvas renderer is used above 2,000 gates.
- A flat ~1,500-gate CPU top level is dense as one drawing. The RV32I goes from about 2,850
  symbols at level 0 to about 260 at level 2 and 16 at level 5; in between, its 16-entry
  instruction ROM still draws as a long chain of muxes. On very large drawings the crossing count
  is noisy from one level to the next (level 1 of the CPU has more crossings than level 0).
- Design choices for the spec's open questions: TypeScript throughout; signed arithmetic deferred
  to v2; latches are errors; desktop-first UI that stacks on tablets.
