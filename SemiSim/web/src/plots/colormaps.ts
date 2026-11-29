// Perceptually uniform colormaps (control points sampled from matplotlib's
// viridis / magma / plasma and a blue-white-red diverging map), expanded to
// 256-entry RGBA lookup tables for WebGL and canvas colorbars.

type Stop = [number, number, number];

const STOPS: Record<string, Stop[]> = {
  viridis: [
    [68, 1, 84], [72, 35, 116], [64, 67, 135], [52, 94, 141], [41, 120, 142],
    [32, 144, 140], [34, 167, 132], [68, 190, 112], [121, 209, 81], [189, 222, 38], [253, 231, 37],
  ],
  magma: [
    [0, 0, 4], [20, 14, 54], [59, 15, 112], [100, 26, 128], [140, 41, 129],
    [183, 55, 121], [222, 73, 104], [247, 112, 92], [254, 159, 109], [254, 207, 146], [252, 253, 191],
  ],
  plasma: [
    [13, 8, 135], [65, 4, 157], [106, 0, 168], [143, 13, 164], [177, 42, 144],
    [204, 71, 120], [225, 100, 98], [242, 132, 75], [252, 166, 54], [252, 206, 37], [240, 249, 33],
  ],
  diverging: [
    [5, 48, 97], [33, 102, 172], [67, 147, 195], [146, 197, 222], [209, 229, 240],
    [247, 247, 247], [253, 219, 199], [244, 165, 130], [214, 96, 77], [178, 24, 43], [103, 0, 31],
  ],
};

export type ColormapName = keyof typeof STOPS;

const cache = new Map<string, Uint8Array>();

export function lut(name: ColormapName): Uint8Array {
  const hit = cache.get(name);
  if (hit) return hit;
  const s = STOPS[name];
  const out = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = (i / 255) * (s.length - 1);
    const k = Math.min(s.length - 2, Math.floor(t));
    const f = t - k;
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(s[k][c] + f * (s[k + 1][c] - s[k][c]));
    out[i * 4 + 3] = 255;
  }
  cache.set(name, out);
  return out;
}

export function cssGradient(name: ColormapName, vertical = true): string {
  const s = STOPS[name];
  const stops = s.map((c, i) => `rgb(${c[0]},${c[1]},${c[2]}) ${((i / (s.length - 1)) * 100).toFixed(1)}%`);
  return `linear-gradient(${vertical ? 'to top' : 'to right'}, ${stops.join(', ')})`;
}
