// Number formatting with proper scientific notation and units.

const SUP: Record<string, string> = { '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };

export function sup(s: string | number): string {
  return String(s)
    .split('')
    .map((c) => SUP[c] ?? c)
    .join('');
}

/** 1.2×10¹⁷ */
export function sci(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const e = Math.floor(Math.log10(Math.abs(v)));
  const m = v / 10 ** e;
  const ms = m.toFixed(digits - 1);
  if (ms === '1.0' || ms === '1') return `10${sup(e)}`;
  if (ms === '-1.0' || ms === '-1') return `−10${sup(e)}`;
  return `${ms}×10${sup(e)}`;
}

const PREFIX: [number, string][] = [
  [1e-15, 'f'],
  [1e-12, 'p'],
  [1e-9, 'n'],
  [1e-6, 'µ'],
  [1e-3, 'm'],
  [1, ''],
  [1e3, 'k'],
  [1e6, 'M'],
];

/** Engineering notation with SI prefix: 12.3 µA */
export function eng(v: number, unit: string, digits = 3): string {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return `0 ${unit}`;
  const a = Math.abs(v);
  if (a < 1e-15) return `${sci(v)} ${unit}`;
  let best = PREFIX[0];
  for (const p of PREFIX) if (a >= p[0]) best = p;
  return `${(v / best[0]).toPrecision(digits)} ${best[1]}${unit}`;
}

export function volts(v: number): string {
  const s = Math.abs(v) < 5e-4 ? '0.00' : v.toFixed(2);
  return `${s.replace('-', '−')} V`;
}

export function fixed(v: number, d = 2): string {
  return v.toFixed(d).replace('-', '−');
}
