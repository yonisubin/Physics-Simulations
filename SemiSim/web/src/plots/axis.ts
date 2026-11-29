// Position axes for 1D device views. MOS structures span nanometres (oxide,
// inversion layer) to fractions of a micron, so their axis is piecewise:
// a synthetic gate-metal strip, the oxide at fixed width, and the silicon
// stretched with asinh so the surface layer is visible.

export interface PosAxis {
  /** Data x (µm) → [0, 1]. */
  fwd: (x: number) => number;
  /** [0, 1] → data x (µm). */
  inv: (u: number) => number;
  ticks: () => { x: number; label: string }[];
  /** Display span reserved for a gate electrode drawn left of the oxide, or 0. */
  gateFrac: number;
  oxide: [number, number] | null;
  unit: string;
}

export function linearAxis(x0: number, x1: number): PosAxis {
  const span = x1 - x0 || 1;
  return {
    fwd: (x) => (x - x0) / span,
    inv: (u) => x0 + u * span,
    ticks: () => niceTicks(x0, x1, 8).map((x) => ({ x, label: fmtTick(x) })),
    gateFrac: 0,
    oxide: null,
    unit: 'µm',
  };
}

export function mosAxis(toxUm: number, depthUm: number, stretchNm = 4): PosAxis {
  const gate = 0.07;
  const oxEnd = 0.17;
  const s = stretchNm * 1e-3;
  const A = Math.asinh(depthUm / s);
  const fwd = (x: number) => {
    if (x <= 0) return gate + (oxEnd - gate) * (1 + x / toxUm);
    return oxEnd + (1 - oxEnd) * (Math.asinh(x / s) / A);
  };
  const inv = (u: number) => {
    if (u <= oxEnd) return -toxUm * (1 - (u - gate) / (oxEnd - gate));
    return s * Math.sinh(((u - oxEnd) / (1 - oxEnd)) * A);
  };
  return {
    fwd,
    inv,
    ticks: () => {
      const out: { x: number; label: string }[] = [{ x: 0, label: '0' }];
      for (const nm of [1, 3, 10, 30, 100, 300, 1000, 3000]) {
        if (nm * 1e-3 < depthUm * 0.98) out.push({ x: nm * 1e-3, label: nm >= 1000 ? `${nm / 1000} µm` : `${nm} nm` });
      }
      out.push({ x: -toxUm, label: `−${+(toxUm * 1e3).toPrecision(3)} nm` });
      return out;
    },
    gateFrac: gate,
    oxide: [-toxUm, 0],
    unit: 'depth',
  };
}

export function niceTicks(a: number, b: number, n: number): number[] {
  const span = b - a;
  if (!(span > 0)) return [a];
  const raw = span / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let t = Math.ceil(a / step) * step; t <= b + 1e-9 * span; t += step) out.push(+t.toPrecision(12));
  return out;
}

export function fmtTick(v: number): string {
  if (Math.abs(v) < 1e-12) return '0';
  return String(+v.toPrecision(4));
}
