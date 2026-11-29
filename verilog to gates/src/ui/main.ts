import './style.css';
import { Diagnostic } from '../common/diagnostics';
import { L0, L1, bigIntToBits, bitsToBigInt, formatBits } from '../common/logic';
import { Span, spansOverlap } from '../common/span';
import { CompileResult, compile } from '../compile';
import { findTopCandidates } from '../elab/elaborate';
import { EXAMPLES } from '../examples';
import { Consolidation, LEVELS, Overrides, ancestors, buildConsolidation } from '../layout/consolidate';
import { LNode, ViewOptions, buildViewGraph, defaultCollapsed, defaultViewOptions } from '../layout/graph';
import { Layout, layoutNetlist } from '../layout/layout';
import { layoutWithElk } from '../layout/elk';
import { FromWorker, HazardReport, ToWorker } from '../sim/protocol';
import { parseValue, runVectors } from '../sim/vectors';
import { DelayLibrary, GATE_INFO, defaultDelays, parseDelayLibrary } from '../synth/gates';
import { toStructuralVerilog, toYosysJson } from '../synth/export';
import { Netlist, NetId, isSequential } from '../synth/netlist';
import { StaResult, TimingPath, analyzeTiming } from '../timing/sta';
import { download, svgToPng } from './download';
import { SourceEditor } from './editor';
import { SchematicView } from './schematic';
import { decodeState, encodeState } from './share';
import { SVG_STYLE, netTitle, renderSvg } from './svg';
import { esc } from './symbols';
import { WaveRow, WaveformView, fmtTime } from './waveform';

// ------------------------------------------------------------------ settings

interface Settings {
  delays: DelayLibrary;
  model: 'inertial' | 'transport';
  adderStyle: 'ripple' | 'cla';
  caseStyle: 'mux' | 'decoder';
  symbols: 'ansi' | 'iec';
  theme: 'auto' | 'light' | 'dark';
  fanoutLimit: number;
  bundleBuses: boolean;
  labelClocks: boolean;
  clockPeriod: number; // 0 = auto
  render: 'auto' | 'svg' | 'canvas';
  engine: 'ours' | 'elk';
  /** Simplified view options (see ViewOptions). */
  /** Consolidation level 0-5 (see LEVELS). */
  level: number;
  maxFanIn: number;
}

const defaultSettings = (): Settings => ({
  delays: defaultDelays(),
  model: 'inertial',
  adderStyle: 'ripple',
  caseStyle: 'mux',
  symbols: 'ansi',
  theme: 'auto',
  fanoutLimit: 8,
  bundleBuses: true,
  labelClocks: true,
  clockPeriod: 0,
  render: 'auto',
  engine: 'ours',
  level: 0,
  maxFanIn: 8,
});

const store = {
  get<T>(k: string): T | null {
    try {
      const v = localStorage.getItem('v2g:' + k);
      return v ? (JSON.parse(v) as T) : null;
    } catch {
      return null;
    }
  },
  set(k: string, v: unknown) {
    try {
      localStorage.setItem('v2g:' + k, JSON.stringify(v));
    } catch {
      /* storage unavailable */
    }
  },
};

const settings: Settings = { ...defaultSettings(), ...(store.get<Partial<Settings>>('settings') ?? {}) };
settings.delays = { ...defaultDelays(), ...settings.delays, gate: { ...defaultDelays().gate, ...(settings.delays?.gate ?? {}) } };
const saveSettings = () => store.set('settings', settings);

// ------------------------------------------------------------------ DOM

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const FILE = 'input.v';

const editor = new SourceEditor($('editor'), '', {
  onChange: () => scheduleCompile(),
  onSelect: (from, to) => onEditorSelect(from, to),
});

const schematic = new SchematicView($('schematic'), $('schematic-inner'), $<HTMLCanvasElement>('schematic-canvas'), $('schematic-empty'), {
  onInputClick: (n, x, y) => onInputClick(n, x, y),
  onBoxClick: (path) => toggleCollapse(path),
  onHoverCell: (c, x, y) => onHover(c, x, y),
  onSelectCell: (c) => selectCell(c),
  onSelectEdge: (e, x, y) => selectEdge(e, x, y),
  onSelectMacro: (n) => selectMacro(n),
  onHoverMacro: (n, x, y) => onHoverMacro(n, x, y),
  onExpandNode: (n) => expandNode(n),
});
const wave = new WaveformView($<HTMLCanvasElement>('wave'));

// ------------------------------------------------------------------ state

let result: CompileResult | null = null;
let nl: Netlist | null = null;
let layout: Layout | null = null;
let view: ViewOptions = defaultViewOptions();
let designKey = '';
let orderSeed: Map<string, number> | undefined;
let sta: StaResult | null = null;
let values: Uint8Array | null = null;
let simNow = 0;
let pending = 0;
let inputValues = new Map<string, bigint>();
let hazards: HazardReport[] = [];
let violations: { kind: string; cell: number; time: number; margin: number }[] = [];
let watched: string[] = [];
let selectedCell: number | null = null;
let selectedEdge: number | null = null;
let selectedMacro: LNode | null = null;
/** Consolidation tree of the current netlist and the user's per-block level choices. */
let tree: Consolidation | null = null;
const overrides: Overrides = new Map();
let highlightPath: TimingPath | null = null;
let topOverride: string | undefined;
/** Per-gate delay edits, keyed by a stable cell key so they survive recompiles. */
const delayEdits = new Map<string, number>(store.get<[string, number][]>('delayEdits') ?? []);
let teach: { step: number; groups: { span: Span; cells: number[] }[] } | null = null;

const cellKey = (id: number) => {
  const c = nl!.cells[id];
  return `${c.hierPath}|${c.type}|${nl!.nets[c.output].name}`;
};
const overridesById = (): Map<number, number> => {
  const m = new Map<number, number>();
  if (!nl) return m;
  for (const c of nl.cells) {
    const k = cellKey(c.id);
    if (delayEdits.has(k)) m.set(c.id, delayEdits.get(k)!);
  }
  return m;
};

// ------------------------------------------------------------------ worker

let worker: Worker | null = null;
let workerBusy = false;
function newWorker(): Worker {
  const w = new Worker(new URL('../sim/worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<FromWorker>) => onWorker(e.data);
  return w;
}
const send = (m: ToWorker) => worker?.postMessage(m);

function onWorker(m: FromWorker): void {
  workerBusy = false;
  if (m.type === 'error') {
    toast('Simulator: ' + m.message);
    return;
  }
  const first = values === null;
  values = m.values;
  simNow = m.now;
  pending = m.pending;
  $('sim-time').textContent = `t = ${fmtTime(simNow)}`;
  if (first) wave.reset(values, simNow);
  wave.addTransitions(m.txNet, m.txTime, m.txValue, simNow);
  schematic.setValues(values, !first);
  for (const v of m.violations) {
    violations.push(v);
    wave.addViolation(v.time, v.kind);
  }
  if (m.hazards) {
    hazards = m.hazards;
    const gl = new Set(m.glitching ?? []);
    schematic.setGlitch(gl);
    if (gl.size) {
      const times = hazards.flatMap((h) => h.times);
      const from = times.length ? Math.min(...times) : simNow;
      const to = times.length ? Math.max(...times) : simNow;
      wave.addGlitch([...gl], from - 1, to + 1);
    }
    if (hazards.length) toast(`${hazards.length} hazard${hazards.length > 1 ? 's' : ''} detected - see the Hazards tab`);
  }
  renderHazards();
  if (selectedEdge !== null || selectedCell !== null) renderInfo();
  if (animating) requestAnimationFrame(tickAnimation);
}

// ------------------------------------------------------------------ playback speed

const SPEEDS = [Infinity, 2000, 500, 100, 20, 5, 1, 0.2, 0.02]; // ps of circuit time per ms
const speedLabel = (s: number) => (s === Infinity ? 'instant' : s >= 1 ? `${s} ps/ms` : `1 ps/${Math.round(1 / s)} ms`);
let speed = SPEEDS[0];
let animating = false;
let lastFrame = 0;
function startAnimation(): void {
  if (speed === Infinity) {
    send({ type: 'advance', until: null });
    return;
  }
  if (!animating) {
    animating = true;
    lastFrame = performance.now();
    requestAnimationFrame(tickAnimation);
  }
}
function tickAnimation(ts: number): void {
  if (!animating || workerBusy) return;
  const dt = Math.min(100, ts - lastFrame);
  lastFrame = ts;
  if (pending === 0) {
    animating = false;
    return;
  }
  workerBusy = true;
  send({ type: 'advance', until: simNow + dt * speed });
}

// ------------------------------------------------------------------ compile pipeline

let compileTimer: number | undefined;
function scheduleCompile(): void {
  clearTimeout(compileTimer);
  compileTimer = window.setTimeout(() => rebuild(false), 300);
}

function rebuild(resetView: boolean): void {
  const source = editor.text;
  store.set('source', source);
  const t0 = performance.now();
  result = compile(source, { file: FILE, top: topOverride, adderStyle: settings.adderStyle, caseStyle: settings.caseStyle });
  showDiagnostics(result.diagnostics);
  editor.setDiagnostics(result.diagnostics, FILE);
  updateTopSelect();
  const status = $('compile-status');
  if (!result.ok || !result.netlist) {
    status.textContent = `${result.diagnostics.filter((d) => d.severity === 'error').length} error(s)`;
    status.className = 'status err';
    return; // keep the last good schematic on screen
  }
  nl = result.netlist;
  tree = buildConsolidation(nl, { maxFanIn: settings.maxFanIn, source });
  const gates = nl.cells.filter((c) => c.type !== 'CONST0' && c.type !== 'CONST1').length;
  status.textContent = `${gates} gates · ${Math.round(performance.now() - t0)} ms`;
  status.className = 'status ok';
  const key = nl.top;
  if (resetView || key !== designKey) {
    designKey = key;
    view = { ...defaultViewOptions(), collapsed: defaultCollapsed(nl), fanoutLimit: settings.fanoutLimit, bundleBuses: settings.bundleBuses, labelClocks: settings.labelClocks };
    orderSeed = undefined;
    overrides.clear();
    watched = [];
    selectedCell = null;
    selectedEdge = null;
    highlightPath = null;
  } else {
    const paths = new Set<string>();
    const walk = (g: Netlist['hierarchy']) => g.children.forEach((c) => (paths.add(c.path), walk(c)));
    walk(nl.hierarchy);
    view.collapsed = new Set([...view.collapsed].filter((p) => paths.has(p)));
  }
  if (selectedCell !== null && selectedCell >= nl.cells.length) selectedCell = null;
  if (teach) buildTeachGroups();
  relayout(!resetView && key === designKey && !!layout);
  runSta();
  restartSim();
  renderHierarchy();
  renderLayoutPanel();
}

function relayout(keepView: boolean): void {
  if (!nl) return;
  view.fanoutLimit = settings.fanoutLimit;
  view.bundleBuses = settings.bundleBuses;
  view.labelClocks = settings.labelClocks;
  view.maxFanIn = settings.maxFanIn;
  // Teaching mode reveals individual gates, so it always uses the full view.
  view.level = teach ? 0 : settings.level;
  view.overrides = teach ? new Map() : overrides;
  view.consolidation = tree ?? undefined;
  $<HTMLInputElement>('detail').value = String(settings.level);
  $('detail-label').textContent = LEVELS[settings.level];
  if (settings.engine === 'elk') {
    const g = buildViewGraph(nl, view);
    const myNl = nl;
    layoutWithElk(g).then((l) => {
      if (nl !== myNl) return;
      layout = l;
      schematic.setLayout(layout, nl, settings.symbols, settings.render, keepView);
      applyHighlights();
      renderLayoutPanel();
    }).catch((e) => toast('ELK layout failed: ' + e));
    return;
  }
  layout = layoutNetlist(nl, view, { seed: orderSeed });
  orderSeed = layout.orderSeed;
  schematic.setLayout(layout, nl, settings.symbols, settings.render, keepView);
  applyHighlights();
}

function runSta(): void {
  if (!nl) return;
  sta = analyzeTiming(nl, settings.delays, overridesById());
  renderTiming();
  applyHighlights();
}

function restartSim(): void {
  if (!nl) return;
  worker?.terminate();
  worker = newWorker();
  workerBusy = false;
  animating = false;
  values = null;
  hazards = [];
  violations = [];
  // Keep input values that still exist.
  const next = new Map<string, bigint>();
  for (const p of nl.inputs) next.set(p.name, inputValues.get(p.name) ?? 0n);
  inputValues = next;
  send({ type: 'init', netlist: nl, delays: settings.delays, model: settings.model, overrides: [...overridesById()] });
  const vals: Record<string, string> = {};
  for (const [k, v] of inputValues) if (v !== 0n) vals[k] = v.toString();
  if (Object.keys(vals).length) {
    send({ type: 'setInputs', values: vals, analyze: false });
    send({ type: 'advance', until: null });
  }
  updateWaveRows();
  renderHazards();
}

function updateWaveRows(): void {
  if (!nl) return;
  const rows: WaveRow[] = [];
  for (const p of [...nl.inputs, ...nl.outputs]) rows.push({ name: p.name, nets: p.nets });
  for (const w of watched) {
    const s = nl.signals.find((x) => x.name === w);
    if (s && !rows.some((r) => r.name === w)) rows.push({ name: w, nets: s.nets, user: true });
    else if (!s) {
      const n = nl.nets.find((x) => x.name === w);
      if (n && !rows.some((r) => r.name === w)) rows.push({ name: w, nets: [n.id], user: true });
    }
  }
  wave.rows = rows;
  wave.draw();
}

function showDiagnostics(list: Diagnostic[]): void {
  const ul = $('diagnostics');
  ul.innerHTML = '';
  for (const d of list) {
    const li = document.createElement('li');
    li.className = d.severity;
    li.textContent = `${d.span.start.line}:${d.span.start.col} ${d.severity}: ${d.message}`;
    li.onclick = () => editor.gotoOffset(d.span.start.offset);
    ul.appendChild(li);
  }
}

function updateTopSelect(): void {
  const wrap = $('top-wrap');
  const sel = $<HTMLSelectElement>('top-select');
  const mods = result?.unit?.modules.map((m) => m.name) ?? [];
  wrap.hidden = mods.length < 2;
  if (mods.length < 2) return;
  const auto = result?.unit ? findTopCandidates(result.unit).at(-1) : undefined;
  const cur = topOverride ?? result?.netlist?.top ?? auto;
  sel.innerHTML = mods.map((m) => `<option value="${esc(m)}" ${m === cur ? 'selected' : ''}>${esc(m)}${m === auto ? ' (auto)' : ''}</option>`).join('');
}
$<HTMLSelectElement>('top-select').onchange = (e) => {
  topOverride = (e.target as HTMLSelectElement).value;
  rebuild(true);
};

// ------------------------------------------------------------------ interactions

function onInputClick(n: LNode, x: number, y: number): void {
  if (!nl) return;
  const nets = n.outPins[0].nets;
  const port = nl.inputs.find((p) => p.nets.includes(nets[0]));
  if (!port) return;
  if (port.nets.length === 1) {
    setInputs({ [port.name]: inputValues.get(port.name) === 1n ? 0n : 1n });
    return;
  }
  if (nets.length === 1) {
    // One bit of an expanded bus.
    const bit = port.nets.indexOf(nets[0]);
    const cur = inputValues.get(port.name) ?? 0n;
    setInputs({ [port.name]: cur ^ (1n << BigInt(bit)) });
    return;
  }
  const pop = $('bus-popover');
  const host = $('schematic').getBoundingClientRect();
  pop.style.left = `${x - host.left + 8}px`;
  pop.style.top = `${y - host.top + 8}px`;
  $('bus-popover-label').textContent = `${port.name} [${port.nets.length - 1}:0] (hex 0x.., decimal or 0b..)`;
  const inp = $<HTMLInputElement>('bus-popover-input');
  inp.value = '0x' + (inputValues.get(port.name) ?? 0n).toString(16);
  pop.hidden = false;
  inp.focus();
  inp.select();
  const apply = () => {
    try {
      const v = parseValue(inp.value);
      if (v === null) throw new Error('enter a value');
      setInputs({ [port.name]: v & ((1n << BigInt(port.nets.length)) - 1n) });
      pop.hidden = true;
    } catch (e) {
      toast(String((e as Error).message));
    }
  };
  $('bus-popover-ok').onclick = apply;
  inp.onkeydown = (e) => {
    if (e.key === 'Enter') apply();
    if (e.key === 'Escape') pop.hidden = true;
  };
}

function setInputs(vals: Record<string, bigint>): void {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(vals)) {
    inputValues.set(k, v);
    out[k] = v.toString();
  }
  send({ type: 'setInputs', values: out, analyze: pending === 0 });
  pending = 1;
  startAnimation();
}

function clockName(): string | null {
  if (!nl) return null;
  const clockInputs = nl.inputs.filter((p) => p.nets.length === 1 && nl!.clocks.some((c) => c === p.nets[0] || driverChainHits(c, p.nets[0])));
  return clockInputs[0]?.name ?? nl.inputs.find((p) => /^clk|clock/i.test(p.name))?.name ?? null;
}
function driverChainHits(net: NetId, target: NetId): boolean {
  // Clock may pass through an inverter (negedge flip-flops).
  let n = net;
  for (let i = 0; i < 4 && nl; i++) {
    if (n === target) return true;
    const d = nl.nets[n].driver;
    if (d < 0 || nl.cells[d].type !== 'NOT') return false;
    n = nl.cells[d].inputs[0];
  }
  return n === target;
}
function clockPeriod(): number {
  if (settings.clockPeriod > 0) return settings.clockPeriod;
  const p = sta?.period ?? 0;
  return Math.max(200, Math.ceil((p * 1.25) / 100) * 100);
}

function stepClock(): void {
  const clk = clockName();
  if (!clk) {
    toast('This design has no clock input');
    return;
  }
  if (pending > 0 && speed !== Infinity) return;
  const period = clockPeriod();
  // Falling edge now, rising edge half a period later; then let the circuit settle.
  inputValues.set(clk, 0n);
  send({ type: 'clockEdge', name: clk, level: 0 });
  send({ type: 'advance', until: simNow + period / 2 });
  inputValues.set(clk, 1n);
  send({ type: 'clockEdge', name: clk, level: 1 });
  if (speed === Infinity) send({ type: 'advance', until: simNow + period });
  else {
    pending = 1;
    startAnimation();
  }
}

let runTimer: number | undefined;
function toggleRun(): void {
  const btn = $('btn-run');
  if (runTimer !== undefined) {
    clearInterval(runTimer);
    runTimer = undefined;
    btn.textContent = 'Run';
    btn.classList.remove('active-toggle');
    return;
  }
  if (!clockName()) {
    toast('This design has no clock input');
    return;
  }
  const hz = Math.max(0.1, Number($<HTMLInputElement>('clock-hz').value) || 1);
  runTimer = window.setInterval(stepClock, 1000 / hz);
  btn.textContent = 'Pause';
  btn.classList.add('active-toggle');
}

function toggleCollapse(path: string): void {
  if (view.collapsed.has(path)) view.collapsed.delete(path);
  else view.collapsed.add(path);
  relayout(true);
  renderHierarchy();
  renderLayoutPanel();
}

function onHover(cell: number | null, x: number, y: number): void {
  const tip = $('tooltip');
  if (cell === null || !nl) {
    tip.hidden = true;
    if (selectedCell === null) editor.mark([]);
    return;
  }
  const c = nl.cells[cell];
  const host = $('schematic').getBoundingClientRect();
  const line = c.srcSpan ? `line ${c.srcSpan.start.line}` : '';
  const arr = sta && Number.isFinite(sta.arrival[c.output]) ? ` · arrives ${sta.arrival[c.output]} ps` : '';
  tip.innerHTML = `<b>${c.type}</b> → ${esc(nl.nets[c.output].name)}<br><span class="muted">${esc(line)}${c.hierPath ? ' · ' + esc(c.hierPath) : ''}${arr}</span>`;
  tip.style.left = `${x - host.left + 14}px`;
  tip.style.top = `${y - host.top + 14}px`;
  tip.hidden = false;
  if (c.srcSpan) editor.mark([c.srcSpan]);
}

function onHoverMacro(n: LNode | null, x: number, y: number): void {
  const tip = $('tooltip');
  if (!n?.macro) {
    tip.hidden = true;
    return;
  }
  const host = $('schematic').getBoundingClientRect();
  tip.innerHTML = `<b>${esc(n.macro.title)}</b><br><span class="muted">${n.macro.span ? 'line ' + n.macro.span.start.line : ''}${n.group ? ' · ' + esc(n.group) : ''} · click for details</span>`;
  tip.style.left = `${x - host.left + 14}px`;
  tip.style.top = `${y - host.top + 14}px`;
  tip.hidden = false;
  if (n.macro.span) editor.mark([n.macro.span]);
}

/** Draw one gate or group at a chosen level: collapse to `gid`, or -1 = the bare gate. */
function showAs(cell: number, gid: number): void {
  if (!tree) return;
  const chain = ancestors(tree, cell); // innermost first
  const idx = gid < 0 ? -1 : chain.indexOf(gid);
  // Open everything outside the target that would otherwise be drawn instead of it.
  for (let i = chain.length - 1; i > idx; i--) {
    const g = tree.groups[chain[i]];
    if (overrides.get(g.key) === 'collapse') overrides.delete(g.key);
    if (g.level <= settings.level) overrides.set(g.key, 'expand');
  }
  if (gid >= 0) {
    const g = tree.groups[gid];
    if (g.level <= settings.level) overrides.delete(g.key);
    else overrides.set(g.key, 'collapse');
  }
  // Module boxes: drawing anything inside an instance needs it expanded.
  const hp = nl!.cells[cell].hierPath;
  if (hp) for (const p of [...view.collapsed]) if (hp === p || hp.startsWith(p + '.')) view.collapsed.delete(p);
  afterLevelChange();
}

/** Open a consolidated block one level (double-click / Info button). */
function expandNode(n: LNode): void {
  if (!tree || !n.macro || n.macro.group < 0) return;
  const g = tree.groups[n.macro.group];
  if (overrides.get(g.key) === 'collapse') overrides.delete(g.key);
  else overrides.set(g.key, 'expand');
  selectedMacro = null;
  afterLevelChange();
}

function afterLevelChange(): void {
  relayout(true);
  renderHierarchy();
  renderLayoutPanel();
  renderInfo();
}

function setLevel(level: number): void {
  settings.level = level;
  saveSettings();
  overrides.clear();
  if (nl && level < 5) view.collapsed = defaultCollapsed(nl);
  orderSeed = undefined;
  selectedMacro = null;
  relayout(false);
  renderHierarchy();
  renderLayoutPanel();
  renderInfo();
}

/** Breadcrumb of every level a gate belongs to, with a button to draw it at that level. */
function levelCrumbs(cell: number, current: number | null): string {
  if (!tree || !nl) return '';
  const chain = ancestors(tree, cell);
  const c = nl.cells[cell];
  const rows = [`<button data-show="-1" class="${current === null ? 'current' : ''}"><span class="lvl">${LEVELS[0]}</span>${esc(c.type)} → ${esc(nl.nets[c.output].name)}</button>`];
  for (const gid of chain) {
    const g = tree.groups[gid];
    rows.push(`<button data-show="${gid}" class="${current === gid ? 'current' : ''}" title="${esc(g.title)}"><span class="lvl">${LEVELS[g.level]}</span>${esc(g.label)} <span class="muted">${esc(g.caption)}</span></button>`);
  }
  if (c.hierPath) rows.push(`<button data-module="${esc(c.hierPath.split('.')[0])}"><span class="lvl">${LEVELS[5]}</span>${esc(c.hierPath.split('.')[0])} <span class="muted">module instance</span></button>`);
  return `<h3>Show at level</h3><div class="crumbs" data-cell="${cell}">${rows.join('')}</div>${overrides.size ? '<div class="row"><button id="reset-levels" class="small">Reset per-block levels</button></div>' : ''}`;
}

function wireCrumbs(): void {
  document.querySelectorAll<HTMLElement>('.crumbs').forEach((box) => {
    const cell = Number(box.dataset.cell);
    box.querySelectorAll<HTMLButtonElement>('button[data-show]').forEach((b) => (b.onclick = () => showAs(cell, Number(b.dataset.show))));
    box.querySelectorAll<HTMLButtonElement>('button[data-module]').forEach((b) => (b.onclick = () => {
      view.collapsed.add(b.dataset.module!);
      selectedMacro = null;
      afterLevelChange();
    }));
  });
  $('reset-levels')?.addEventListener('click', () => {
    overrides.clear();
    afterLevelChange();
  });
}

function selectMacro(n: LNode): void {
  selectedMacro = n;
  selectedCell = null;
  selectedEdge = null;
  schematic.select(null);
  schematic.setHighlight(new Set(n.macro?.cells ?? []));
  if (n.macro?.span) editor.mark([n.macro.span], 'cm-linked', true);
  showTab('info');
  renderInfo();
}

function selectCell(cell: number | null): void {
  selectedCell = cell;
  selectedEdge = null;
  selectedMacro = null;
  schematic.select(cell);
  if (cell !== null && nl) {
    const c = nl.cells[cell];
    if (c.srcSpan) editor.mark([c.srcSpan], 'cm-linked', true);
    showTab('info');
  }
  renderInfo();
}

function selectEdge(edge: number | null, _x: number, _y: number): void {
  selectedEdge = edge;
  selectedCell = null;
  selectedMacro = null;
  schematic.select(null);
  if (edge !== null) showTab('info');
  renderInfo();
}

/** Editor -> schematic: highlight the gates produced by the selected text (or the cursor line). */
function onEditorSelect(from: number, to: number): void {
  if (!nl) return;
  const range = from === to ? editor.lineRange(from) : { from, to };
  const sel: Span = { file: FILE, start: { line: 0, col: 0, offset: range.from }, end: { line: 0, col: 0, offset: Math.max(range.to, range.from + 1) } };
  const cells = new Set<number>();
  for (const c of nl.cells) if (c.srcSpan && c.srcSpan.file === FILE && spansOverlap(c.srcSpan, sel)) cells.add(c.id);
  schematic.setHighlight(cells);
}

function applyHighlights(): void {
  if (!nl || !sta) return;
  const showCrit = $<HTMLInputElement>('chk-critical').checked;
  const p = highlightPath ?? sta.critical;
  if (showCrit && p) schematic.setCritical(new Set(p.cells), new Set(p.nets));
  else schematic.setCritical(new Set(), new Set());
}

// ------------------------------------------------------------------ panels

function showTab(name: string): void {
  document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll<HTMLElement>('.tab-body').forEach((d) => (d.hidden = d.id !== 'tab-' + name));
  store.set('tab', name);
}
document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab!)));

function netValueText(nets: NetId[]): string {
  if (!values) return '-';
  const bits = nets.map((n) => values![n]);
  const v = bitsToBigInt(bits);
  if (v === null) return formatBits(bits, 'bin');
  if (nets.length === 1) return String(v);
  return `0x${v.toString(16)} = ${v} = 0b${v.toString(2).padStart(nets.length, '0')}`;
}

function renderInfo(): void {
  const el = $('tab-info');
  if (!nl) {
    el.innerHTML = '<p class="muted">Compile a design to inspect it.</p>';
    return;
  }
  if (selectedMacro?.macro && layout?.nodes.includes(selectedMacro)) {
    const n = selectedMacro;
    const m = n.macro!;
    const counts: Record<string, number> = {};
    for (const id of m.cells) counts[nl.cells[id].type] = (counts[nl.cells[id].type] ?? 0) + 1;
    const arr = (nets: NetId[]) => (sta ? Math.max(...nets.map((x) => sta!.arrival[x]).filter(Number.isFinite)) : NaN);
    const inArr = arr(n.inPins.flatMap((p) => p.nets));
    const outArr = arr(n.outPins.flatMap((p) => p.nets));
    const pinRow = (p: LNode['inPins'][number]) => `<dt>${esc(p.name || '·')}</dt><dd>${p.nets.length} bit${p.nets.length > 1 ? 's' : ''} = ${netValueText(p.nets)}</dd>`;
    el.innerHTML = `
      <h3>${esc(n.kind === 'macro' && !n.type ? 'Block' : 'Gate group')}</h3>
      <p>${esc(m.title)}</p>
      <dl class="kv">
        <dt>source</dt><dd>${m.span ? `<a href="#" id="goto-src">line ${m.span.start.line}</a>` : '-'}</dd>
        <dt>instance</dt><dd>${esc(n.group || '(top)')}</dd>
        <dt>gates inside</dt><dd>${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}</dd>
        <dt>output arrival</dt><dd>${Number.isFinite(outArr) ? outArr + ' ps' : '-'}</dd>
        <dt>delay through</dt><dd>${Number.isFinite(outArr) && Number.isFinite(inArr) ? outArr - inArr + ' ps (latest input to latest output)' : '-'}</dd>
      </dl>
      <div class="row"><button id="expand-node">Open one level</button></div>
      <h3>Inputs</h3><dl class="kv">${n.inPins.map(pinRow).join('')}</dl>
      <h3>Outputs</h3><dl class="kv">${n.outPins.map(pinRow).join('')}</dl>
      ${levelCrumbs(m.cells[0], m.group)}
      <p class="muted">Double-click a block to open it one level. Simulation and timing always use the individual gates.</p>`;
    $('goto-src')?.addEventListener('click', (e) => {
      e.preventDefault();
      if (m.span) editor.gotoOffset(m.span.start.offset);
    });
    $('expand-node').onclick = () => expandNode(n);
    wireCrumbs();
    return;
  }
  if (selectedCell !== null) {
    const c = nl.cells[selectedCell];
    const out = c.output;
    const lib = settings.delays;
    const base = isSequential(c.type) ? lib.dff.clkToQ : c.type === 'RAM' ? lib.ram.read : lib.gate[c.type] ?? 0;
    const cur = delayEdits.get(cellKey(c.id)) ?? base;
    el.innerHTML = `
      <h3>Gate</h3>
      <dl class="kv">
        <dt>type</dt><dd>${c.type} <span class="muted">${esc(GATE_INFO[c.type].description)}</span></dd>
        <dt>output</dt><dd>${esc(nl.nets[out].name)}</dd>
        <dt>value</dt><dd>${netValueText([out])}</dd>
        <dt>source</dt><dd>${c.srcSpan ? `<a href="#" id="goto-src">line ${c.srcSpan.start.line}</a>` : '-'}</dd>
        <dt>instance</dt><dd>${esc(c.hierPath || '(top)')}</dd>
        <dt>arrival</dt><dd>${sta && Number.isFinite(sta.arrival[out]) ? sta.arrival[out] + ' ps' : '-'}</dd>
        <dt>slack</dt><dd>${sta && Number.isFinite(sta.slack[out]) ? sta.slack[out] + ' ps' : '-'}</dd>
      </dl>
      <h3>Delay</h3>
      <div class="row"><input type="number" id="gate-delay" min="0" step="1" value="${cur}" /> ps
        <button id="gate-delay-reset" class="small">default (${base})</button></div>
      <p class="muted">Edit one gate's delay and watch the critical path move.</p>
      ${levelCrumbs(c.id, null)}`;
    wireCrumbs();
    $('goto-src')?.addEventListener('click', (e) => {
      e.preventDefault();
      if (c.srcSpan) editor.gotoOffset(c.srcSpan.start.offset);
    });
    $<HTMLInputElement>('gate-delay').onchange = (e) => setGateDelay(c.id, Number((e.target as HTMLInputElement).value));
    $('gate-delay-reset').onclick = () => setGateDelay(c.id, null);
    return;
  }
  if (selectedEdge !== null && layout) {
    const e = layout.edges[selectedEdge];
    if (!e) return;
    const name = netTitle(nl, e.nets);
    const arr = sta ? Math.max(...e.nets.map((n) => sta!.arrival[n]).filter(Number.isFinite)) : NaN;
    const d = nl.nets[e.nets[0]].driver;
    const sig = nl.nets[e.nets[0]].names[0]?.sig;
    el.innerHTML = `
      <h3>Wire</h3>
      <dl class="kv">
        <dt>name</dt><dd>${esc(name)}</dd>
        <dt>width</dt><dd>${e.nets.length} bit${e.nets.length > 1 ? 's' : ''}</dd>
        <dt>value</dt><dd>${netValueText(e.nets)}</dd>
        <dt>arrival</dt><dd>${Number.isFinite(arr) ? arr + ' ps' : '-'}</dd>
        <dt>driver</dt><dd>${d >= 0 ? nl.cells[d].type : 'primary input'}</dd>
        ${e.feedback ? '<dt>note</dt><dd>feedback wire (through a flip-flop)</dd>' : ''}
      </dl>
      <div class="row"><button id="watch-wire">Add to waveform</button>${e.nets.length > 1 && sig ? `<button id="expand-bus">Expand bus</button>` : ''}</div>`;
    $('watch-wire').onclick = () => {
      const label = e.nets.length > 1 && sig ? sig : nl!.nets[e.nets[0]].name;
      if (!watched.includes(label)) watched.push(label);
      updateWaveRows();
    };
    $('expand-bus')?.addEventListener('click', () => {
      if (sig) view.expandedBuses.add(sig);
      relayout(true);
    });
    return;
  }
  const stats: Record<string, number> = {};
  for (const c of nl.cells) if (c.type !== 'CONST0' && c.type !== 'CONST1') stats[c.type] = (stats[c.type] ?? 0) + 1;
  el.innerHTML = `
    <h3>${esc(nl.top)}</h3>
    <dl class="kv">${Object.entries(stats).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    <h3>How to use</h3>
    <ul class="muted" style="padding-left:16px;margin:0">
      <li>Click an input port to toggle it (buses ask for a value).</li>
      <li>Click a gate to see its source line, timing and delay.</li>
      <li>Select Verilog text to highlight the gates it produced.</li>
      <li>Click a module box to expand it; click a wire to add it to the waveform.</li>
      <li>Wires: <span style="color:var(--wire1)">green = 1</span>, <span style="color:var(--wire0)">gray = 0</span>, <span style="color:var(--wirex)">red = X</span>, <span style="color:var(--wirebus)">blue = bus</span>.</li>
    </ul>`;
}

function setGateDelay(cell: number, d: number | null): void {
  const k = cellKey(cell);
  if (d === null || !Number.isFinite(d) || d < 0) delayEdits.delete(k);
  else delayEdits.set(k, d);
  store.set('delayEdits', [...delayEdits]);
  runSta();
  send({ type: 'config', overrides: [...overridesById()] });
  renderInfo();
}

function renderTiming(): void {
  const el = $('tab-timing');
  if (!nl || !sta) {
    el.innerHTML = '';
    return;
  }
  const s = sta;
  const lib = settings.delays;
  const head = s.fmaxMHz !== null
    ? `<div class="big">${s.fmaxMHz >= 1000 ? (s.fmaxMHz / 1000).toFixed(2) + ' GHz' : s.fmaxMHz.toFixed(1) + ' MHz'}</div>
       <div class="muted">maximum clock frequency · minimum period ${s.period} ps</div>`
    : `<div class="big">${s.maxDelay} ps</div><div class="muted">longest combinational delay (no flip-flops)</div>`;
  const b = s.breakdown;
  const bar = b ? `<div class="bar" title="clk→q + logic + setup">
      <span style="width:${(b.clkToQ / s.period) * 100}%;background:#64748b"></span>
      <span style="width:${(b.logic / s.period) * 100}%;background:var(--crit)"></span>
      <span style="width:${(b.setup / s.period) * 100}%;background:#a855f7"></span></div>
      <div class="legend"><span><i style="background:#64748b"></i>clk→q ${b.clkToQ}</span><span><i style="background:var(--crit)"></i>logic ${b.logic}</span><span><i style="background:#a855f7"></i>setup ${b.setup}</span></div>
      <p class="muted">f<sub>max</sub> = 1 / (t<sub>clk→q</sub> + t<sub>logic,max</sub> + t<sub>setup</sub>)</p>` : '';
  const crit = s.critical;
  const stepList = crit ? crit.nets.map((n) => `${esc(nl!.nets[n].name)} <span class="muted">@${s.arrival[n]}</span>`) : [];
  const steps = (stepList.length > 16 ? [...stepList.slice(0, 8), `<span class="muted">… ${stepList.length - 16} more …</span>`, ...stepList.slice(-8)] : stepList).join(' → ');
  const rows = s.paths.slice(0, 30).map((p, i) => `<tr class="clickable ${p.slack < 0 ? 'bad' : ''}" data-path="${i}"><td>${esc(p.start)}</td><td>${esc(p.end)}</td><td>${p.arrival}</td><td>${p.slack}</td></tr>`).join('');
  const hold = s.hold.slice(0, 8).map((h) => `<tr class="${h.slack < 0 ? 'bad' : ''}"><td>${esc(h.end)}</td><td>${h.minArrival}</td><td>${h.slack}</td></tr>`).join('');
  el.innerHTML = `
    ${head}${bar}
    <div class="row">Adder style:
      <button id="adder-ripple" class="small ${settings.adderStyle === 'ripple' ? 'active-toggle' : ''}">ripple-carry</button>
      <button id="adder-cla" class="small ${settings.adderStyle === 'cla' ? 'active-toggle' : ''}">carry-lookahead</button>
    </div>
    <h3>Critical path ${crit ? `(${crit.arrival} ps)` : ''}</h3>
    <div class="path">${steps || '<span class="muted">none</span>'}</div>
    <h3>Paths (worst slack first)</h3>
    <table class="t"><thead><tr><th>start</th><th>end</th><th>delay</th><th>slack</th></tr></thead><tbody>${rows}</tbody></table>
    ${s.hold.length ? `<h3>Hold checks (shortest paths, hold = ${lib.dff.hold} ps)</h3>
    <table class="t"><thead><tr><th>end</th><th>min arrival</th><th>slack</th></tr></thead><tbody>${hold}</tbody></table>
    <p class="${s.holdViolations ? 'bad' : 'good'}">${s.holdViolations} hold violation(s)</p>` : ''}
    <p class="muted">Delays are illustrative, not silicon data. Edit them in Settings or per gate in Info.</p>`;
  $('adder-ripple').onclick = () => setAdder('ripple');
  $('adder-cla').onclick = () => setAdder('cla');
  el.querySelectorAll<HTMLTableRowElement>('tr[data-path]').forEach((tr) => {
    tr.onclick = () => {
      highlightPath = s.paths[Number(tr.dataset.path)];
      $<HTMLInputElement>('chk-critical').checked = true;
      applyHighlights();
    };
  });
}

function setAdder(style: 'ripple' | 'cla'): void {
  settings.adderStyle = style;
  saveSettings();
  rebuild(false);
  renderSettings();
}

function renderHazards(): void {
  const el = $('tab-hazards');
  if (!nl) {
    el.innerHTML = '';
    return;
  }
  const cards = hazards.map((h) => `
    <div class="card">
      <div class="title">${esc(h.name)}: ${h.kind} hazard, ${h.width} ps pulse</div>
      ${h.filtered ? `<div class="muted">With inertial delays this pulse is filtered before it reaches the output; switch to transport to see it.</div>` : ''}
      ${h.observedAt.length ? `<div class="muted">reaches: ${h.observedAt.map(esc).join(', ')}</div>` : ''}
      ${h.paths.map((p, i) => `<div class="path">path ${i + 1} (${p.delay} ps): ${p.nets.map((n) => `${esc(n.name)}@${n.time}`).join(' → ')}</div>`).join('')}
      <p>${esc(h.suggestion)}</p>
    </div>`).join('');
  const viol = violations.slice(-20).reverse().map((v) => `<tr class="bad"><td>${v.kind}</td><td>${esc(nl!.nets[nl!.cells[v.cell].output].name)}</td><td>${fmtTime(v.time)}</td><td>${v.margin} ps</td></tr>`).join('');
  el.innerHTML = `
    <div class="row">Delay model:
      <button id="model-inertial" class="small ${settings.model === 'inertial' ? 'active-toggle' : ''}">inertial</button>
      <button id="model-transport" class="small ${settings.model === 'transport' ? 'active-toggle' : ''}">transport</button>
    </div>
    <p class="muted">Toggle an input: nets that change more than once before settling flash red and are listed here with the two paths that reconverge.</p>
    ${cards || '<p class="muted">No hazards for the last input change.</p>'}
    <h3>Setup / hold violations</h3>
    ${viol ? `<table class="t"><thead><tr><th>kind</th><th>flip-flop</th><th>time</th><th>by</th></tr></thead><tbody>${viol}</tbody></table>` : '<p class="muted">None.</p>'}`;
  $('model-inertial').onclick = () => setModel('inertial');
  $('model-transport').onclick = () => setModel('transport');
}

function setModel(m: 'inertial' | 'transport'): void {
  settings.model = m;
  saveSettings();
  send({ type: 'config', model: m });
  renderHazards();
  renderSettings();
}

function renderHierarchy(): void {
  const el = $('tab-hier');
  if (!nl) return;
  const item = (g: Netlist['hierarchy']): string => {
    const kids = g.children.map((c) => `<li><label><input type="checkbox" data-path="${esc(c.path)}" ${view.collapsed.has(c.path) ? '' : 'checked'} /> ${esc(c.instName)} <span class="muted">${esc(c.module)}</span></label>${c.children.length ? `<ul class="tree">${item(c)}</ul>` : ''}</li>`).join('');
    return kids;
  };
  el.innerHTML = nl.hierarchy.children.length
    ? `<p class="muted">Checked = expanded into gates; unchecked = drawn as a box.</p>
       <div class="row"><button id="hier-expand" class="small">Expand all</button><button id="hier-collapse" class="small">Collapse all</button></div>
       <div><b>${esc(nl.top)}</b><ul class="tree">${item(nl.hierarchy)}</ul></div>`
    : '<p class="muted">This design has no sub-module instances.</p>';
  el.querySelectorAll<HTMLInputElement>('input[data-path]').forEach((cb) => (cb.onchange = () => toggleCollapse(cb.dataset.path!)));
  $('hier-expand')?.addEventListener('click', () => {
    view.collapsed.clear();
    relayout(true);
    renderHierarchy();
  });
  $('hier-collapse')?.addEventListener('click', () => {
    view.collapsed = defaultCollapsed(nl!);
    relayout(true);
    renderHierarchy();
  });
}

function renderVectors(): void {
  const el = $('tab-vectors');
  el.innerHTML = `
    <p class="muted">CSV with a header of port names. Inputs are applied each row (one clock cycle if the design has <code>clk</code>); outputs are checked. Values: decimal, 0x.., 0b.., or x for don't care.</p>
    <textarea id="vec-text" spellcheck="false">${esc(store.get<string>('vectors') ?? '')}</textarea>
    <div class="row"><button id="vec-template" class="small">Template</button><label class="small"><input type="file" id="vec-file" accept=".csv,text/csv" hidden /><span class="muted" style="cursor:pointer;text-decoration:underline">Load file…</span></label><button id="vec-run" class="primary">Run</button></div>
    <div id="vec-out"></div>`;
  const ta = $<HTMLTextAreaElement>('vec-text');
  $('vec-template').onclick = () => {
    if (!nl) return;
    const clk = clockName();
    const cols = [...nl.inputs.filter((p) => p.name !== clk).map((p) => p.name), ...nl.outputs.map((p) => p.name)];
    ta.value = cols.join(',') + '\n' + cols.map(() => '0').join(',') + '\n';
  };
  $<HTMLInputElement>('vec-file').onchange = async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) ta.value = await f.text();
  };
  $('vec-run').onclick = () => {
    if (!nl) return;
    store.set('vectors', ta.value);
    const out = $('vec-out');
    try {
      const res = runVectors(nl, ta.value, clockName() ?? 'clk');
      const bad = res.filter((r) => !r.ok).length;
      out.innerHTML = `<p class="${bad ? 'bad' : 'good'}">${res.length - bad}/${res.length} rows match</p>
        <table class="t"><thead><tr><th>line</th><th>check</th></tr></thead><tbody>${res.map((r) => `<tr class="${r.ok ? '' : 'bad'}"><td>${r.line}</td><td>${r.checks.map((c) => `${esc(c.name)}=${c.actual}${c.ok ? '' : ` (expected ${c.expected})`}`).join(', ')}</td></tr>`).join('')}</tbody></table>`;
    } catch (e) {
      out.innerHTML = `<p class="bad">${esc(String((e as Error).message))}</p>`;
    }
  };
}

let elkMetrics: Layout['metrics'] | null = null;
function renderLayoutPanel(): void {
  const el = $('tab-layout');
  if (!layout) {
    el.innerHTML = '';
    return;
  }
  const m = layout.metrics;
  const row = (k: string, a: number | string, b?: number | string) => `<tr><td>${k}</td><td>${a}</td>${elkMetrics ? `<td>${b ?? ''}</td>` : ''}</tr>`;
  el.innerHTML = `
    <table class="t"><thead><tr><th>metric</th><th>${settings.engine === 'elk' ? 'ELK' : 'ours'}</th>${elkMetrics ? '<th>ELK.js</th>' : ''}</tr></thead><tbody>
      ${row('wire crossings', m.crossings, elkMetrics?.crossings)}
      ${row('wire length', m.wireLength, elkMetrics?.wireLength)}
      ${row('bends / connection', m.bendsPerNet, elkMetrics?.bendsPerNet)}
      ${row('layout time', m.timeMs + ' ms', elkMetrics ? elkMetrics.timeMs + ' ms' : '')}
      ${row('nodes / dummies', `${m.nodes} / ${m.dummies}`)}
      ${row('layers', m.layers)}
    </tbody></table>
    <div class="row"><button id="elk-compare" class="small">Compare with ELK.js</button></div>
    <h3>Consolidation levels</h3>
    <table class="t"><thead><tr><th>level</th><th>groups in this design</th></tr></thead><tbody>
      ${LEVELS.map((name, L) => `<tr class="clickable ${L === settings.level ? 'bad' : ''}" data-level="${L}"><td>${L} ${name}</td><td>${L === 0 ? (nl ? nl.cells.length : 0) + ' gates' : L === 5 ? (nl ? defaultCollapsed(nl).size : 0) + ' instances' : (tree?.groups.filter((g) => g.level === L).length ?? 0) + ' groups'}</td></tr>`).join('')}
    </tbody></table>
    <p class="muted">1 Cells: half/full adders, carry cells, mux trees, decoders, AND-OR, wide gates · 2 Operators: word adders, comparators, shifters, bus gates, registers · 3 Statements: one block per assign/always · 4 Stages: connected combinational logic between registers · 5 Modules. ${overrides.size} per-block override(s).</p>
    <div class="settings-grid">
      <label for="opt-fanin">Largest wide-gate fan-in</label><input type="number" id="opt-fanin" min="3" max="32" value="${settings.maxFanIn}" />
    </div>
    <p class="muted">Drawing only: simulation, timing and exported netlists always use the individual gates.</p>
    <h3>View</h3>
    <div class="settings-grid">
      <label for="opt-engine">Layout engine</label><select id="opt-engine"><option value="ours">ours (circuit-aware)</option><option value="elk">ELK.js layered (fallback)</option></select>
      <label for="opt-bundle">Bundle buses</label><input type="checkbox" id="opt-bundle" ${settings.bundleBuses ? 'checked' : ''} />
      <label for="opt-clk">Clock/reset as labels</label><input type="checkbox" id="opt-clk" ${settings.labelClocks ? 'checked' : ''} />
      <label for="opt-fanout">Fan-out label limit</label><input type="number" id="opt-fanout" min="2" max="64" value="${settings.fanoutLimit}" />
      <label for="opt-render">Renderer</label><select id="opt-render"><option value="auto">auto (canvas above 2,000 gates)</option><option value="svg">SVG</option><option value="canvas">Canvas</option></select>
    </div>
    ${view.expandedBuses.size ? `<div class="row">Expanded buses: ${[...view.expandedBuses].map(esc).join(', ')} <button id="collapse-buses" class="small">re-bundle</button></div>` : ''}`;
  $<HTMLSelectElement>('opt-engine').value = settings.engine;
  $<HTMLSelectElement>('opt-render').value = settings.render;
  $('elk-compare').onclick = async () => {
    if (!nl) return;
    elkMetrics = (await layoutWithElk(buildViewGraph(nl, view))).metrics;
    renderLayoutPanel();
  };
  const relayoutWith = (f: () => void) => {
    f();
    saveSettings();
    elkMetrics = null;
    relayout(true);
    renderLayoutPanel();
  };
  $<HTMLSelectElement>('opt-engine').onchange = (e) => relayoutWith(() => (settings.engine = (e.target as HTMLSelectElement).value as Settings['engine']));
  $<HTMLSelectElement>('opt-render').onchange = (e) => relayoutWith(() => (settings.render = (e.target as HTMLSelectElement).value as Settings['render']));
  $<HTMLInputElement>('opt-bundle').onchange = (e) => relayoutWith(() => (settings.bundleBuses = (e.target as HTMLInputElement).checked));
  $<HTMLInputElement>('opt-clk').onchange = (e) => relayoutWith(() => (settings.labelClocks = (e.target as HTMLInputElement).checked));
  $<HTMLInputElement>('opt-fanout').onchange = (e) => relayoutWith(() => (settings.fanoutLimit = Math.max(2, Number((e.target as HTMLInputElement).value) || 8)));
  $('collapse-buses')?.addEventListener('click', () => relayoutWith(() => view.expandedBuses.clear()));
  $<HTMLInputElement>('opt-fanin').onchange = (e) => relayoutWith(() => {
    settings.maxFanIn = Math.min(32, Math.max(3, Number((e.target as HTMLInputElement).value) || 8));
    if (nl) tree = buildConsolidation(nl, { maxFanIn: settings.maxFanIn, source: editor.text });
  });
  el.querySelectorAll<HTMLTableRowElement>('tr[data-level]').forEach((tr) => (tr.onclick = () => setLevel(Number(tr.dataset.level))));
}

function renderSettings(): void {
  const el = $('tab-settings');
  const d = settings.delays;
  const gateRows = ['NOT', 'BUF', 'AND2', 'OR2', 'NAND2', 'NOR2', 'XOR2', 'XNOR2', 'MUX2'].map((g) => `<label for="d-${g}">${g}</label><input type="number" id="d-${g}" data-gate="${g}" min="0" value="${d.gate[g]}" />`).join('');
  el.innerHTML = `
    <h3>Synthesis</h3>
    <div class="settings-grid">
      <label for="s-adder">Adder style</label><select id="s-adder"><option value="ripple">ripple-carry</option><option value="cla">carry-lookahead</option></select>
      <label for="s-case">case lowering</label><select id="s-case"><option value="mux">MUX2 chain</option><option value="decoder">decoder + AND-OR</option></select>
    </div>
    <h3>Simulation</h3>
    <div class="settings-grid">
      <label for="s-model">Delay model</label><select id="s-model"><option value="inertial">inertial</option><option value="transport">transport</option></select>
      <label for="s-period">Clock period (ps, 0 = auto)</label><input type="number" id="s-period" min="0" value="${settings.clockPeriod}" />
      <label for="s-wire">Wire delay per extra fan-out (ps)</label><input type="number" id="s-wire" min="0" value="${d.wirePerFanout}" />
    </div>
    <h3>Gate delays (ps, illustrative)</h3>
    <div class="settings-grid">${gateRows}
      <label for="d-clkq">DFF clk→q</label><input type="number" id="d-clkq" min="0" value="${d.dff.clkToQ}" />
      <label for="d-setup">DFF setup</label><input type="number" id="d-setup" min="0" value="${d.dff.setup}" />
      <label for="d-hold">DFF hold</label><input type="number" id="d-hold" min="0" value="${d.dff.hold}" />
    </div>
    <div class="row"><label><input type="file" id="d-file" accept=".json,application/json" hidden /><span style="cursor:pointer;text-decoration:underline">Load delay library JSON…</span></label>
      <button id="d-reset" class="small">Reset delays</button><button id="d-save" class="small">Save as JSON</button></div>
    <h3>Appearance</h3>
    <div class="settings-grid">
      <label for="s-sym">Gate symbols</label><select id="s-sym"><option value="ansi">ANSI (distinctive shapes)</option><option value="iec">IEC (rectangular)</option></select>
      <label for="s-theme">Theme</label><select id="s-theme"><option value="auto">follow system</option><option value="light">light</option><option value="dark">dark</option></select>
    </div>
    <p class="muted">${delayEdits.size} per-gate delay edit(s). <button id="d-clear-edits" class="small">clear</button></p>`;
  $<HTMLSelectElement>('s-adder').value = settings.adderStyle;
  $<HTMLSelectElement>('s-case').value = settings.caseStyle;
  $<HTMLSelectElement>('s-model').value = settings.model;
  $<HTMLSelectElement>('s-sym').value = settings.symbols;
  $<HTMLSelectElement>('s-theme').value = settings.theme;
  $<HTMLSelectElement>('s-adder').onchange = (e) => setAdder((e.target as HTMLSelectElement).value as 'ripple' | 'cla');
  $<HTMLSelectElement>('s-case').onchange = (e) => {
    settings.caseStyle = (e.target as HTMLSelectElement).value as Settings['caseStyle'];
    saveSettings();
    rebuild(false);
  };
  $<HTMLSelectElement>('s-model').onchange = (e) => setModel((e.target as HTMLSelectElement).value as 'inertial' | 'transport');
  $<HTMLInputElement>('s-period').onchange = (e) => {
    settings.clockPeriod = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
    saveSettings();
  };
  const delaysChanged = () => {
    saveSettings();
    runSta();
    send({ type: 'config', delays: settings.delays });
  };
  $<HTMLInputElement>('s-wire').onchange = (e) => {
    d.wirePerFanout = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
    delaysChanged();
  };
  el.querySelectorAll<HTMLInputElement>('input[data-gate]').forEach((inp) => (inp.onchange = () => {
    d.gate[inp.dataset.gate!] = Math.max(0, Number(inp.value) || 0);
    delaysChanged();
  }));
  $<HTMLInputElement>('d-clkq').onchange = (e) => ((d.dff.clkToQ = Math.max(0, Number((e.target as HTMLInputElement).value) || 0)), delaysChanged());
  $<HTMLInputElement>('d-setup').onchange = (e) => ((d.dff.setup = Math.max(0, Number((e.target as HTMLInputElement).value) || 0)), delaysChanged());
  $<HTMLInputElement>('d-hold').onchange = (e) => ((d.dff.hold = Math.max(0, Number((e.target as HTMLInputElement).value) || 0)), delaysChanged());
  $<HTMLInputElement>('d-file').onchange = async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      settings.delays = parseDelayLibrary(await f.text());
      delaysChanged();
      renderSettings();
      toast('Delay library loaded');
    } catch (err) {
      toast('Invalid delay library: ' + (err as Error).message);
    }
  };
  $('d-reset').onclick = () => {
    settings.delays = defaultDelays();
    delaysChanged();
    renderSettings();
  };
  $('d-save').onclick = () => download('delays.json', JSON.stringify(settings.delays, null, 2), 'application/json');
  $('d-clear-edits').onclick = () => {
    delayEdits.clear();
    store.set('delayEdits', []);
    runSta();
    send({ type: 'config', overrides: [] });
    renderSettings();
  };
  $<HTMLSelectElement>('s-sym').onchange = (e) => {
    settings.symbols = (e.target as HTMLSelectElement).value as Settings['symbols'];
    saveSettings();
    relayout(true);
  };
  $<HTMLSelectElement>('s-theme').onchange = (e) => {
    settings.theme = (e.target as HTMLSelectElement).value as Settings['theme'];
    applyTheme();
  };
}

function applyTheme(): void {
  if (settings.theme === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', settings.theme);
  saveSettings();
  if (values) schematic.setValues(values, false);
  wave.draw();
}

// ------------------------------------------------------------------ teaching mode

function buildTeachGroups(): void {
  if (!nl) return;
  const groups = new Map<string, { span: Span; cells: number[]; first: number }>();
  for (const c of nl.cells) {
    if (c.type === 'CONST0' || c.type === 'CONST1') continue;
    const sp = c.stmtSpan ?? c.srcSpan;
    if (!sp) continue;
    const k = `${sp.file}:${sp.start.offset}`;
    const g = groups.get(k) ?? { span: sp, cells: [], first: c.seq };
    g.cells.push(c.id);
    g.first = Math.min(g.first, c.seq);
    groups.set(k, g);
  }
  const list = [...groups.values()].sort((a, b) => a.first - b.first);
  teach = { step: Math.min(teach?.step ?? 1, list.length), groups: list };
  renderTeach();
}

function renderTeach(): void {
  if (!teach || !nl) return;
  const { step, groups } = teach;
  const visible = new Set<number>();
  for (let i = 0; i < step; i++) groups[i].cells.forEach((c) => visible.add(c));
  const cur = groups[step - 1];
  schematic.setTeach(visible, new Set(cur?.cells ?? []));
  if (cur) {
    editor.mark([cur.span], 'cm-teach', true);
    const text = editor.text.slice(cur.span.start.offset, cur.span.end.offset).split('\n')[0];
    $('teach-label').textContent = `Step ${step}/${groups.length} · line ${cur.span.start.line}: ${text} → +${cur.cells.length} gate${cur.cells.length > 1 ? 's' : ''}`;
  } else $('teach-label').textContent = `Step 0/${groups.length}: nothing synthesised yet`;
}

function toggleTeach(): void {
  const bar = $('teach-bar');
  if (teach) {
    teach = null;
    bar.hidden = true;
    schematic.setTeach(null, new Set());
    editor.mark([]);
    $('btn-teach').classList.remove('active-toggle');
    return;
  }
  // Teaching mode shows every gate: expand all instances.
  view.collapsed.clear();
  relayout(true);
  renderHierarchy();
  bar.hidden = false;
  $('btn-teach').classList.add('active-toggle');
  teach = { step: 1, groups: [] };
  buildTeachGroups();
}
$('teach-prev').onclick = () => teach && ((teach.step = Math.max(0, teach.step - 1)), renderTeach());
$('teach-next').onclick = () => teach && ((teach.step = Math.min(teach.groups.length, teach.step + 1)), renderTeach());
$('teach-all').onclick = () => teach && ((teach.step = teach.groups.length), renderTeach());

// ------------------------------------------------------------------ share & export

async function share(): Promise<void> {
  const hash = await encodeState({ source: editor.text, top: topOverride, adderStyle: settings.adderStyle });
  history.replaceState(null, '', '#' + hash);
  try {
    await navigator.clipboard.writeText(location.href);
    toast('Link copied: it reproduces this exact circuit');
  } catch {
    toast('Link is in the address bar');
  }
}

async function doExport(kind: string): Promise<void> {
  if (!nl || !layout) return;
  const dark = document.documentElement.getAttribute('data-theme') === 'dark' || (settings.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  const svg = renderSvg(layout, nl, { symbols: settings.symbols, values: values ?? undefined, standalone: true, dark });
  if (kind === 'svg') download(`${nl.top}.svg`, svg, 'image/svg+xml');
  else if (kind === 'png') download(`${nl.top}.png`, await svgToPng(svg, layout.width, layout.height, 2));
  else if (kind === 'json') download(`${nl.top}.json`, JSON.stringify(toYosysJson(nl), null, 2), 'application/json');
  else if (kind === 'verilog') download(`${nl.top}_gates.v`, toStructuralVerilog(nl));
  void SVG_STYLE;
}

// ------------------------------------------------------------------ misc UI

let toastTimer: number | undefined;
function toast(msg: string): void {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 2800);
}

function loadSource(src: string, resetView = true): void {
  topOverride = undefined;
  inputValues.clear();
  editor.setText(src);
  rebuild(resetView);
}

function initControls(): void {
  const sel = $<HTMLSelectElement>('example-select');
  sel.innerHTML = `<option value="">Choose…</option>` + EXAMPLES.map((e) => `<option value="${e.id}" title="${esc(e.blurb)}">${esc(e.title)}</option>`).join('');
  sel.onchange = () => {
    const ex = EXAMPLES.find((e) => e.id === sel.value);
    if (ex) {
      loadSource(ex.source);
      toast(ex.blurb);
      history.replaceState(null, '', location.pathname);
    }
  };
  $('btn-reset').onclick = () => {
    values = null;
    hazards = [];
    violations = [];
    send({ type: 'reset' });
    const vals: Record<string, string> = {};
    for (const [k, v] of inputValues) if (v !== 0n) vals[k] = v.toString();
    if (Object.keys(vals).length) {
      send({ type: 'setInputs', values: vals, analyze: false });
      send({ type: 'advance', until: null });
    }
    schematic.setGlitch(new Set());
  };
  $('btn-step').onclick = stepClock;
  $('btn-run').onclick = toggleRun;
  const sp = $<HTMLInputElement>('speed');
  sp.oninput = () => {
    speed = SPEEDS[Number(sp.value)];
    $('speed-label').textContent = speedLabel(speed);
    if (speed === Infinity && pending > 0) send({ type: 'advance', until: null });
  };
  $('btn-fit').onclick = () => schematic.fit();
  $('btn-zoom-in').onclick = () => schematic.zoomBy(1.25);
  $('btn-zoom-out').onclick = () => schematic.zoomBy(0.8);
  $<HTMLInputElement>('detail').oninput = (e) => setLevel(Number((e.target as HTMLInputElement).value));
  $<HTMLInputElement>('chk-critical').onchange = () => {
    highlightPath = null;
    applyHighlights();
  };
  $('btn-teach').onclick = toggleTeach;
  $('btn-share').onclick = () => void share();
  const menu = $('export-menu');
  $('btn-export').onclick = (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
  };
  document.addEventListener('click', () => (menu.hidden = true));
  menu.querySelectorAll<HTMLButtonElement>('button[data-export]').forEach((b) => (b.onclick = () => void doExport(b.dataset.export!)));
  $('btn-theme').onclick = () => {
    const dark = settings.theme === 'dark' || (settings.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    settings.theme = dark ? 'light' : 'dark';
    applyTheme();
    renderSettings();
  };
  $('btn-wave-fit').onclick = () => wave.fit();
  $('btn-wave-clear').onclick = () => {
    watched = [];
    updateWaveRows();
  };
  document.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('.cm-editor, input, textarea, select')) return;
    if (e.key === 's') stepClock();
    if (e.key === 'Escape') $('bus-popover').hidden = true;
  });
}

async function main(): Promise<void> {
  initControls();
  applyTheme();
  renderSettings();
  renderVectors();
  const tab = store.get<string>('tab');
  if (tab) showTab(tab);
  const shared = location.hash ? await decodeState(location.hash) : null;
  if (shared) {
    if (shared.adderStyle === 'ripple' || shared.adderStyle === 'cla') settings.adderStyle = shared.adderStyle;
    topOverride = shared.top;
    editor.setText(shared.source);
    rebuild(true);
    renderSettings();
    return;
  }
  const saved = store.get<string>('source');
  loadSource(saved ?? EXAMPLES[0].source);
  renderInfo();
}

void main();

// Exposed for debugging and end-to-end tests.
(window as unknown as Record<string, unknown>).__v2g = {
  get netlist() {
    return nl;
  },
  get layout() {
    return layout;
  },
  get sta() {
    return sta;
  },
  get values() {
    return values;
  },
  get hazards() {
    return hazards;
  },
  get simTime() {
    return simNow;
  },
  setInputs: (v: Record<string, number>) => setInputs(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, BigInt(x)]))),
  loadSource,
  stepClock,
  bits: (n: bigint, w: number) => bigIntToBits(n, w),
  L0,
  L1,
};
