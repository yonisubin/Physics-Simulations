// Application state (zustand). Simulation results are a list of bias points;
// the bias control scrubs through them, so every view is linked (FR-24).
import { create } from 'zustand';
import type { BiasPoint, Convergence, DeviceInfo } from '../physics/types';
import { DEFAULTS, DEFAULT_MODELS, PRIMARY, type DeviceKind, type DeviceState, type Models } from './params';

export type RunStatus = 'idle' | 'running' | 'done' | 'error';
export type Field2D = 'logn' | 'logp' | 'psi' | 'efield' | 'rho' | 'current' | 'r' | 'ec';
export interface Cutline {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Results {
  key: string;
  device: DeviceKind;
  info: DeviceInfo | null;
  equilibrium: Convergence | null;
  points: BiasPoint[];
  total: number;
  status: RunStatus;
  error: string | null;
  startedAt: number;
  elapsedMs: number;
}

export interface AppState {
  device: DeviceKind;
  devices: DeviceState;
  models: Models;
  temperature: number;
  /** Value of the primary bias control per device (scrubs the sweep). */
  bias: Record<DeviceKind, number>;
  /** Selected curve (families). */
  curve: number;
  results: Results;
  stale: boolean;
  playing: boolean;
  /** While a sweep streams in, keep the bias on the newest point. */
  follow: boolean;
  hoverX: number | null;
  theme: 'dark' | 'light';
  view1d: 'bands' | 'carriers';
  field2d: Field2D;
  cutline: Cutline | null;
  stretchY: boolean;
  showTheory: boolean;
  showParticles: boolean;
  showMesh: boolean;
  logCurrent: boolean;
  advanced: boolean;
  lesson: { id: string; step: number } | null;
  highlight: { x0: number; x1: number; label: string } | null;
  set: (p: Partial<AppState>) => void;
  setDevice: (d: DeviceKind) => void;
  setBias: (v: number) => void;
}

export const emptyResults = (device: DeviceKind): Results => ({
  key: '',
  device,
  info: null,
  equilibrium: null,
  points: [],
  total: 0,
  status: 'idle',
  error: null,
  startedAt: 0,
  elapsedMs: 0,
});

export const useStore = create<AppState>((set) => ({
  device: 'diode',
  devices: JSON.parse(JSON.stringify(DEFAULTS)),
  models: { ...DEFAULT_MODELS },
  temperature: 300,
  bias: { diode: 0, moscap: 0, mosfet: 0 },
  curve: 0,
  results: emptyResults('diode'),
  stale: true,
  playing: false,
  follow: false,
  hoverX: null,
  theme: 'dark',
  view1d: 'bands',
  field2d: 'logn',
  cutline: null,
  stretchY: true,
  showTheory: true,
  showParticles: true,
  showMesh: false,
  logCurrent: true,
  advanced: false,
  lesson: null,
  highlight: null,
  set: (p) => set(p),
  setDevice: (d) => set({ device: d, results: emptyResults(d), stale: true, playing: false, curve: 0, highlight: null }),
  setBias: (v) => set((s) => ({ bias: { ...s.bias, [s.device]: v }, follow: false })),
}));

/** Swept bias value of a point (primary contact, or drain for output families). */
export function sweptValue(p: BiasPoint, device: DeviceKind, outputMode: boolean): number {
  if (device === 'mosfet' && outputMode) return p.meta.biases.drain ?? 0;
  return p.meta.biases[PRIMARY[device].contact] ?? 0;
}

/** Index of the point nearest to the current bias control (within the selected curve). */
export function selectedIndex(s: AppState): number {
  const pts = s.results.points;
  if (!pts.length) return -1;
  const output = s.device === 'mosfet' && s.devices.mosfet.sweep.mode === 'output';
  const v = s.bias[s.device];
  let best = -1;
  let bd = Infinity;
  for (let i = 0; i < pts.length; i++) {
    if (output && pts[i].meta.curve !== s.curve) continue;
    const d = Math.abs(sweptValue(pts[i], s.device, output) - v);
    if (d < bd - 1e-12) {
      bd = d;
      best = i;
    }
  }
  return best;
}

export function useSelectedPoint(): BiasPoint | null {
  return useStore((s) => {
    const i = selectedIndex(s);
    return i >= 0 ? s.results.points[i] : null;
  });
}
