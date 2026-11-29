// Analytic reference curves drawn on top of the simulated terminal curves, so
// the UI shows where textbook models hold and where they fail.
import type { DeviceInfo } from './types';
import type { DiodeParams, Models, MosfetParams } from '../state/params';

const Q = 1.602176634e-19;
const EPS_SI = 11.7 * 8.8541878128e-14;

function caugheyThomas(n: number, electron: boolean, vt300ratio = 1): number {
  const p = electron ? { min: 68.5, max: 1414, ref: 9.2e16, a: 0.711 } : { min: 44.9, max: 470.5, ref: 2.23e17, a: 0.719 };
  return (p.min + (p.max * vt300ratio - p.min) / (1 + (n / p.ref) ** p.a));
}

/**
 * Ideal (Shockley) diffusion current and Sah–Noyce–Shockley depletion-region
 * recombination current of the 1D diode, in A.
 */
export function diodeTheory(info: DeviceInfo, p: DiodeParams, models: Models, v: number[]) {
  const vt = info.vt;
  const ni = info.ni;
  const muN = models.mobility === 'constant' ? 1350 : caugheyThomas(p.na, true);
  const muP = models.mobility === 'constant' ? 480 : caugheyThomas(p.nd, false);
  const dn = muN * vt;
  const dp = muP * vt;
  const ln = Math.sqrt(dn * p.tau);
  const lp = Math.sqrt(dp * p.tau);
  const vbi = info.analytic.vbi;
  const w0 = (info.analytic.w0_um ?? 0) * 1e-4;
  const xp = (w0 * p.nd) / (p.na + p.nd);
  const xn = (w0 * p.na) / (p.na + p.nd);
  const wp = Math.max(1e-7, p.junction_um * 1e-4 - xp);
  const wn = Math.max(1e-7, (p.length_um - p.junction_um) * 1e-4 - xn);
  // Minority-carrier diffusion with an ohmic contact at distance W: coth(W/L).
  const coth = (x: number) => 1 / Math.tanh(x);
  const js = Q * ni * ni * ((dn / (ln * p.na)) * coth(wp / ln) + (dp / (lp * p.nd)) * coth(wn / lp));
  const ideal = v.map((x) => p.area_cm2 * js * Math.expm1(x / vt));
  const recomb = v.map((x) => {
    const w = Math.sqrt((2 * EPS_SI * Math.max(vbi - x, 0.05)) / Q * (p.na + p.nd) / (p.na * p.nd));
    return (p.area_cm2 * Q * ni * w) / (2 * p.tau) * Math.expm1(x / (2 * vt));
  });
  return { ideal, recomb, js };
}

/** Long-channel square-law drain current per µm of width (A/µm). */
export function squareLaw(info: DeviceInfo, p: MosfetParams, vgs: number, vds: number): number {
  const a = info.analytic;
  const beta = a.mu_n_const * a.cox * (1 / p.channel_length_um);
  const vov = vgs - a.vth;
  if (vov <= 0) return 0;
  const v = Math.min(vds, vov);
  return beta * (vov * v - (v * v) / 2);
}
