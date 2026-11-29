import { NetlistBuilder } from './builder';
import { NetId } from './netlist';

export type AdderStyle = 'ripple' | 'cla';

/**
 * Add two equal-width vectors (LSB first). Ripple-carry uses a chain of full adders;
 * 'cla' uses a Kogge-Stone parallel-prefix carry network (logarithmic depth).
 */
export function add(b: NetlistBuilder, x: NetId[], y: NetId[], cin: NetId, style: AdderStyle): { sum: NetId[]; cout: NetId } {
  const n = x.length;
  if (style === 'ripple' || n <= 2) {
    const sum: NetId[] = [];
    let c = cin;
    for (let i = 0; i < n; i++) {
      // Full adder: s = a ^ b ^ c, cout = (a & b) | (c & (a ^ b))
      const cin = c;
      const id = b.beginCell('adder-bit', i);
      const p = b.xor(x[i], y[i]);
      sum.push(b.xor(p, c));
      c = b.or(b.and(x[i], y[i]), b.and(c, p));
      b.endCell(id, [
        { name: 'A', dir: 'input', nets: [x[i]] },
        { name: 'B', dir: 'input', nets: [y[i]] },
        { name: 'Ci', dir: 'input', nets: [cin] },
        { name: 'S', dir: 'output', nets: [sum[i]] },
        { name: 'Co', dir: 'output', nets: [c] },
      ]);
    }
    return { sum, cout: c };
  }
  const { p, g } = pgCells(b, x, y);
  const carries = prefixCarries(b, g, p, cin);
  const sum = p.map((pi, i) => b.xor(pi, carries[i]));
  return { sum, cout: carries[n] };
}

/**
 * Kogge-Stone prefix: returns carries c[0..n] where c[0] = cin and c[i+1] is the carry out of bit i.
 * Group (G, P) combine: (G, P) o (G', P') = (G | P & G', P & P').
 */
/** Propagate/generate pair per bit (a half adder each), tagged as PG cells. */
function pgCells(b: NetlistBuilder, x: NetId[], y: NetId[]): { p: NetId[]; g: NetId[] } {
  const p: NetId[] = [];
  const g: NetId[] = [];
  x.forEach((xi, i) => {
    const id = b.beginCell('pg', i);
    p.push(b.xor(xi, y[i]));
    g.push(b.and(xi, y[i]));
    b.endCell(id, [
      { name: 'A', dir: 'input', nets: [xi] },
      { name: 'B', dir: 'input', nets: [y[i]] },
      { name: 'P', dir: 'output', nets: [p[i]] },
      { name: 'G', dir: 'output', nets: [g[i]] },
    ]);
  });
  return { p, g };
}

export function prefixCarries(b: NetlistBuilder, g: NetId[], p: NetId[], cin: NetId): NetId[] {
  const id = b.beginCell('lookahead');
  const out = prefixCarriesInner(b, g, p, cin);
  b.endCell(id, [
    { name: 'G', dir: 'input', nets: g },
    { name: 'P', dir: 'input', nets: p },
    { name: 'Ci', dir: 'input', nets: [cin] },
    { name: 'C', dir: 'output', nets: out.slice(1) },
  ]);
  return out;
}

function prefixCarriesInner(b: NetlistBuilder, g: NetId[], p: NetId[], cin: NetId): NetId[] {
  const n = g.length;
  // Fold cin into bit 0's generate: G0 = g0 | p0 & cin.
  let G = g.slice();
  let P = p.slice();
  G[0] = b.or(g[0], b.and(p[0], cin));
  for (let d = 1; d < n; d *= 2) {
    const G2 = G.slice();
    const P2 = P.slice();
    for (let i = d; i < n; i++) {
      G2[i] = b.or(G[i], b.and(P[i], G[i - d]));
      P2[i] = b.and(P[i], P[i - d]);
    }
    G = G2;
    P = P2;
  }
  return [cin, ...G];
}

/** x - y (two's complement, same width). cout = 1 means no borrow (x >= y). */
export function sub(b: NetlistBuilder, x: NetId[], y: NetId[], style: AdderStyle): { diff: NetId[]; cout: NetId } {
  const r = add(b, x, y.map((v) => b.not(v)), b.const(1), style);
  return { diff: r.sum, cout: r.cout };
}

/** Unsigned x < y, computed as the borrow of x - y (carry chain only). */
export function lessThan(b: NetlistBuilder, x: NetId[], y: NetId[], style: AdderStyle): NetId {
  const ny = y.map((v) => b.not(v));
  let cout: NetId;
  if (style === 'ripple' || x.length <= 2) {
    let c = b.const(1);
    for (let i = 0; i < x.length; i++) {
      const cin = c;
      const id = b.beginCell('carry', i);
      const p = b.xor(x[i], ny[i]);
      c = b.or(b.and(x[i], ny[i]), b.and(c, p));
      b.endCell(id, [
        { name: 'A', dir: 'input', nets: [x[i]] },
        { name: 'B', dir: 'input', nets: [ny[i]] },
        { name: 'Ci', dir: 'input', nets: [cin] },
        { name: 'Co', dir: 'output', nets: [c] },
      ]);
    }
    cout = c;
  } else {
    const { p, g } = pgCells(b, x, ny);
    cout = prefixCarries(b, g, p, b.const(1))[x.length];
  }
  return b.not(cout);
}

/** Equality: XNOR per bit, then a balanced AND tree. */
export function equal(b: NetlistBuilder, x: NetId[], y: NetId[]): NetId {
  return b.reduce(x.map((xi, i) => b.xnor(xi, y[i])), (p, q) => b.and(p, q), 1);
}

/** Shift left/right by a constant; result has the same width. */
export function shiftConst(b: NetlistBuilder, x: NetId[], amount: number, left: boolean): NetId[] {
  const n = x.length;
  const z = b.const(0);
  const out: NetId[] = [];
  for (let i = 0; i < n; i++) {
    const src = left ? i - amount : i + amount;
    out.push(src >= 0 && src < n ? x[src] : z);
  }
  return out;
}

/** Barrel shifter: log2 stages of MUX2, one per bit of the shift amount. */
export function shiftVar(b: NetlistBuilder, x: NetId[], amt: NetId[], left: boolean): NetId[] {
  let cur = x;
  const n = x.length;
  const zero = b.const(0);
  const overflow: NetId[] = [];
  for (let k = 0; k < amt.length; k++) {
    const dist = 2 ** k;
    if (dist >= n) {
      overflow.push(amt[k]);
      continue;
    }
    const shifted = shiftConst(b, cur, dist, left);
    cur = cur.map((c, i) => b.mux(c, shifted[i], amt[k]));
  }
  if (overflow.length) {
    // Any high shift bit set shifts everything out.
    const big = b.reduce(overflow, (p, q) => b.or(p, q), 0);
    cur = cur.map((c) => b.mux(c, zero, big));
  }
  return cur;
}

/** Array multiplier: rows of AND partial products accumulated with adders. Result width = x.length. */
export function multiply(b: NetlistBuilder, x: NetId[], y: NetId[], style: AdderStyle): NetId[] {
  const n = x.length;
  const zero = b.const(0);
  let acc: NetId[] = x.map((xi) => b.and(xi, y[0]));
  for (let j = 1; j < n; j++) {
    // Partial product row j, shifted left by j, truncated to n bits.
    const row: NetId[] = [];
    for (let i = 0; i < n; i++) row.push(i - j >= 0 ? b.and(x[i - j], y[j]) : zero);
    // Only bits j..n-1 change; add on that slice for a smaller array.
    const hi = add(b, acc.slice(j), row.slice(j), zero, style).sum;
    acc = [...acc.slice(0, j), ...hi];
  }
  return acc;
}

/** Decoder line: 1 when `bits` equals the constant `value`. */
export function matchConst(b: NetlistBuilder, bits: NetId[], value: bigint, care?: bigint): NetId {
  const terms: NetId[] = [];
  for (let i = 0; i < bits.length; i++) {
    if (care !== undefined && ((care >> BigInt(i)) & 1n) === 0n) continue;
    const one = ((value >> BigInt(i)) & 1n) === 1n;
    terms.push(one ? bits[i] : b.not(bits[i]));
  }
  if (care === undefined && value >> BigInt(bits.length) !== 0n) return b.const(0);
  return b.reduce(terms, (p, q) => b.and(p, q), 1);
}
