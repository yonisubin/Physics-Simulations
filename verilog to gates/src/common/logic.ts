/**
 * Four-state logic values. Encoded as small integers so they fit in typed arrays.
 * Z is reserved (tri-state is out of scope for v1) and is treated as X when read.
 */
export const L0 = 0;
export const L1 = 1;
export const LX = 2;
export const LZ = 3;
export type Logic = 0 | 1 | 2 | 3;

export function logicChar(v: number): string {
  return v === L0 ? '0' : v === L1 ? '1' : v === LZ ? 'z' : 'x';
}

export function not4(a: number): number {
  return a === L0 ? L1 : a === L1 ? L0 : LX;
}
export function and4(a: number, b: number): number {
  if (a === L0 || b === L0) return L0;
  if (a === L1 && b === L1) return L1;
  return LX;
}
export function or4(a: number, b: number): number {
  if (a === L1 || b === L1) return L1;
  if (a === L0 && b === L0) return L0;
  return LX;
}
export function xor4(a: number, b: number): number {
  if (a > 1 || b > 1) return LX;
  return a ^ b;
}
export function mux4(a: number, b: number, s: number): number {
  if (s === L0) return a > 1 ? LX : a;
  if (s === L1) return b > 1 ? LX : b;
  // Unknown select: known only if both data inputs agree.
  if (a === b && a <= 1) return a;
  return LX;
}

/** Pack an array of bits (LSB first) into a bigint, or null if any bit is X/Z. */
export function bitsToBigInt(bits: ArrayLike<number>): bigint | null {
  let v = 0n;
  for (let i = bits.length - 1; i >= 0; i--) {
    const b = bits[i];
    if (b > 1) return null;
    v = (v << 1n) | BigInt(b);
  }
  return v;
}

export function bigIntToBits(v: bigint, width: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < width; i++) out.push(Number((v >> BigInt(i)) & 1n));
  return out;
}

/** Format bits (LSB first) as a binary string, MSB first. */
export function bitsToString(bits: ArrayLike<number>): string {
  let s = '';
  for (let i = bits.length - 1; i >= 0; i--) s += logicChar(bits[i]);
  return s;
}

/** Format as hex when fully known, otherwise binary with x's. */
export function formatBits(bits: ArrayLike<number>, radix: 'hex' | 'bin' | 'dec' = 'hex'): string {
  const v = bitsToBigInt(bits);
  if (v === null) return bitsToString(bits);
  if (bits.length === 1) return String(v);
  if (radix === 'dec') return v.toString(10);
  if (radix === 'bin') return bitsToString(bits);
  return '0x' + v.toString(16).padStart(Math.ceil(bits.length / 4), '0');
}
