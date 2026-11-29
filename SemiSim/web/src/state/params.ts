// Device parameters as edited in the UI, their defaults, presets, and the
// mapping to the core's SimulationRequest.
import type { SimulationRequest } from '../physics/types';

export type DeviceKind = 'diode' | 'moscap' | 'mosfet';

export interface DiodeParams {
  na: number;
  nd: number;
  length_um: number;
  junction_um: number;
  profile: 'abrupt' | 'linear';
  grade_um: number;
  tau: number; // s, both carriers
  area_cm2: number;
}

export interface MosParams {
  tox_nm: number;
  doping: number;
  substrate: 'p' | 'n';
  gate: 'n_poly' | 'p_poly' | 'metal';
  workfunction_ev: number;
  qf_cm2: number;
}

export interface MosfetParams {
  channel_length_um: number;
  width_um: number;
  tox_nm: number;
  substrate_doping: number;
  sd_doping: number;
  junction_depth_um: number;
  gate: 'n_poly' | 'p_poly' | 'metal';
  workfunction_ev: number;
}

export interface Models {
  mobility: 'constant' | 'doping_dependent';
  velocity_saturation: boolean;
  srh: boolean;
  auger: boolean;
}

export interface DiodeSweep {
  start: number;
  stop: number;
  step: number;
}
export type MosSweep = DiodeSweep;
export interface MosfetSweep {
  mode: 'transfer' | 'output';
  vgs_start: number;
  vgs_stop: number;
  vgs_steps: number;
  vds_fixed: number;
  vds_stop: number;
  vds_steps: number;
  vgs_family: number[];
}

export interface DeviceState {
  diode: { params: DiodeParams; sweep: DiodeSweep };
  moscap: { params: MosParams; sweep: MosSweep };
  mosfet: { params: MosfetParams; sweep: MosfetSweep };
}

export const DEFAULTS: DeviceState = {
  diode: {
    params: { na: 1e17, nd: 1e16, length_um: 2, junction_um: 1, profile: 'abrupt', grade_um: 0.2, tau: 1e-7, area_cm2: 1e-4 },
    sweep: { start: -2, stop: 0.8, step: 0.02 },
  },
  moscap: {
    params: { tox_nm: 10, doping: 1e17, substrate: 'p', gate: 'n_poly', workfunction_ev: 4.6, qf_cm2: 0 },
    sweep: { start: -3, stop: 3, step: 0.05 },
  },
  mosfet: {
    params: { channel_length_um: 1, width_um: 1, tox_nm: 10, substrate_doping: 1e17, sd_doping: 1e20, junction_depth_um: 0.1, gate: 'n_poly', workfunction_ev: 4.6 },
    sweep: { mode: 'transfer', vgs_start: 0, vgs_stop: 2, vgs_steps: 11, vds_fixed: 0.1, vds_stop: 2, vds_steps: 11, vgs_family: [1, 1.5, 2] },
  },
};

export const DEFAULT_MODELS: Models = { mobility: 'constant', velocity_saturation: false, srh: true, auger: false };

/** The contact swept by the bias control, per device. */
export const PRIMARY: Record<DeviceKind, { contact: string; label: string }> = {
  diode: { contact: 'anode', label: 'V_A' },
  moscap: { contact: 'gate', label: 'V_G' },
  mosfet: { contact: 'gate', label: 'V_GS' },
};

function gateSpec(g: MosParams['gate'], wf: number) {
  return g === 'metal' ? { type: 'metal', workfunction_ev: wf } : { type: g };
}

function steps(start: number, stop: number, step: number) {
  return Math.max(2, Math.round(Math.abs(stop - start) / Math.max(step, 1e-3)) + 1);
}

export function buildRequest(kind: DeviceKind, d: DeviceState, models: Models, temperature: number): SimulationRequest {
  const common = { models, temperature_k: temperature, include_fields: true };
  if (kind === 'diode') {
    const p = d.diode.params;
    const s = d.diode.sweep;
    return {
      ...common,
      device: {
        type: 'diode',
        na: p.na,
        nd: p.nd,
        length_um: p.length_um,
        junction_um: p.junction_um,
        profile: p.profile === 'abrupt' ? { type: 'abrupt' } : { type: 'linear', width_um: p.grade_um },
        lifetimes: { tau_n: p.tau, tau_p: p.tau, trap_level_ev: 0 },
        area_cm2: p.area_cm2,
      },
      sweep: { type: 'sweep', contact: 'anode', start: s.start, stop: s.stop, steps: steps(s.start, s.stop, s.step) },
    };
  }
  if (kind === 'moscap') {
    const p = d.moscap.params;
    const s = d.moscap.sweep;
    return {
      ...common,
      device: { type: 'mos_cap', tox_nm: p.tox_nm, doping: p.doping, substrate: p.substrate, gate: gateSpec(p.gate, p.workfunction_ev), qf_cm2: p.qf_cm2 },
      sweep: { type: 'sweep', contact: 'gate', start: s.start, stop: s.stop, steps: steps(s.start, s.stop, s.step) },
    };
  }
  const p = d.mosfet.params;
  const s = d.mosfet.sweep;
  const device = {
    type: 'mosfet',
    channel_length_um: p.channel_length_um,
    width_um: p.width_um,
    tox_nm: p.tox_nm,
    substrate_doping: p.substrate_doping,
    sd_doping: p.sd_doping,
    junction_depth_um: p.junction_depth_um,
    gate: gateSpec(p.gate, p.workfunction_ev),
  };
  if (s.mode === 'transfer') {
    return {
      ...common,
      device,
      sweep: { type: 'sweep', contact: 'gate', start: s.vgs_start, stop: s.vgs_stop, steps: s.vgs_steps, fixed: { drain: s.vds_fixed } },
    };
  }
  return {
    ...common,
    device,
    sweep: { type: 'family', outer_contact: 'gate', outer_values: s.vgs_family, contact: 'drain', start: 0, stop: s.vds_stop, steps: s.vds_steps },
  };
}

export interface Preset {
  id: string;
  name: string;
  device: DeviceKind;
  description: string;
  apply: (d: DeviceState, m: Models) => { d: DeviceState; m: Models; bias?: number };
}

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

export const PRESETS: Preset[] = [
  {
    id: 'diode',
    name: 'Silicon p-n diode',
    device: 'diode',
    description: 'Abrupt junction, N_A = 10¹⁷, N_D = 10¹⁶ cm⁻³, τ = 100 ns.',
    apply: (d, m) => ({ d: { ...d, diode: clone(DEFAULTS.diode) }, m: { ...m, ...DEFAULT_MODELS }, bias: 0 }),
  },
  {
    id: 'leaky-diode',
    name: 'Leaky diode (short lifetime)',
    device: 'diode',
    description: 'τ = 1 ns: recombination in the depletion region dominates at low bias (ideality → 2).',
    apply: (d, m) => ({ d: { ...d, diode: { ...clone(DEFAULTS.diode), params: { ...DEFAULTS.diode.params, tau: 1e-9, na: 1e16, nd: 1e16 } } }, m: { ...m, ...DEFAULT_MODELS }, bias: 0.3 }),
  },
  {
    id: 'graded-diode',
    name: 'Linearly graded junction',
    device: 'diode',
    description: 'Doping ramps over 0.4 µm: wider depletion region, lower peak field.',
    apply: (d, m) => ({ d: { ...d, diode: { ...clone(DEFAULTS.diode), params: { ...DEFAULTS.diode.params, profile: 'linear', grade_um: 0.4, na: 1e17, nd: 1e17 } } }, m: { ...m, ...DEFAULT_MODELS }, bias: -1 }),
  },
  {
    id: 'moscap',
    name: 'MOS capacitor (10 nm oxide)',
    device: 'moscap',
    description: 'p-substrate, n⁺-poly gate: accumulation → depletion → inversion.',
    apply: (d, m) => ({ d: { ...d, moscap: clone(DEFAULTS.moscap) }, m: { ...m, ...DEFAULT_MODELS }, bias: 0 }),
  },
  {
    id: 'thick-moscap',
    name: 'Thick-oxide C–V test structure',
    device: 'moscap',
    description: '50 nm oxide, N_A = 10¹⁶, fixed charge 3×10¹¹ cm⁻²: watch the C–V curve shift.',
    apply: (d, m) => ({ d: { ...d, moscap: { params: { ...DEFAULTS.moscap.params, tox_nm: 50, doping: 1e16, qf_cm2: 3e11 }, sweep: { start: -5, stop: 5, step: 0.05 } } }, m: { ...m, ...DEFAULT_MODELS }, bias: 0 }),
  },
  {
    id: 'mosfet',
    name: 'Long-channel MOSFET',
    device: 'mosfet',
    description: 'L = 1 µm, t_ox = 10 nm. Sweep V_GS and watch the inversion channel form.',
    apply: (d, m) => ({ d: { ...d, mosfet: clone(DEFAULTS.mosfet) }, m: { ...m, ...DEFAULT_MODELS }, bias: 0 }),
  },
  {
    id: 'mosfet-output',
    name: 'MOSFET output curves (saturation)',
    device: 'mosfet',
    description: 'I_D–V_DS family with doping-dependent mobility and velocity saturation: pinch-off.',
    apply: (d, m) => ({
      d: { ...d, mosfet: { params: clone(DEFAULTS.mosfet.params), sweep: { ...DEFAULTS.mosfet.sweep, mode: 'output', vgs_family: [1, 1.5, 2], vds_stop: 2, vds_steps: 9 } } },
      m: { ...m, mobility: 'doping_dependent', velocity_saturation: true, srh: true, auger: false },
      bias: 0,
    }),
  },
  {
    id: 'short-mosfet',
    name: 'Short-channel MOSFET (DIBL)',
    device: 'mosfet',
    description: 'L = 0.25 µm, t_ox = 5 nm, V_DS = 1 V: the drain lowers the source barrier.',
    apply: (d, m) => ({
      d: {
        ...d,
        mosfet: {
          params: { ...DEFAULTS.mosfet.params, channel_length_um: 0.25, tox_nm: 5, substrate_doping: 3e17, junction_depth_um: 0.06 },
          sweep: { ...DEFAULTS.mosfet.sweep, mode: 'transfer', vgs_start: 0, vgs_stop: 1.5, vgs_steps: 11, vds_fixed: 1.0 },
        },
      },
      m: { ...m, mobility: 'doping_dependent', velocity_saturation: true, srh: true, auger: false },
      bias: 0,
    }),
  },
];
