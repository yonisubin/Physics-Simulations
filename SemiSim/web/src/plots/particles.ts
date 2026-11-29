// Animated carriers for the band diagram. Each species is a cloud of markers
// whose density follows log10 of the carrier concentration and whose drift
// follows the local current (v = J / qn), so drift, diffusion, injection and
// depletion are visible at a glance. Purely illustrative: the solver result is
// the band/density data, the particles only animate it.

export interface CarrierModel {
  /** Display coordinates (0..1) of the semiconductor nodes, ascending. */
  u: number[];
  /** Target density weight per node in [0, 1]. */
  w: number[];
  /** Display velocity per node (display units per second). */
  v: number[];
}

const Q = 1.602176634e-19;

function gauss() {
  const a = Math.random() || 1e-9;
  return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * Math.random());
}

/** Density weight on a shared log scale: `top` decade → 1, `top − span` → 0. */
export function weight(n: number, top: number, span = 9): number {
  if (!(n > 0)) return 0;
  const t = (Math.log10(n) - (top - span)) / span;
  return t <= 0 ? 0 : t >= 1 ? 1 : t ** 1.3;
}

/** Map a physical velocity (cm/s) to a gentle display speed. */
export function displaySpeed(vcm: number): number {
  const a = Math.abs(vcm);
  if (!(a > 10)) return 0;
  const s = Math.min(1, (Math.log10(a) - 1) / 6);
  return Math.sign(vcm) * 0.09 * s;
}

export function velocityFromCurrent(j: number, dens: number, electron: boolean): number {
  if (!(dens > 0)) return 0;
  const v = j / (Q * dens);
  return electron ? -v : v;
}

export class CarrierCloud {
  u: Float64Array;
  e: Float64Array;
  alive: Uint8Array;
  private cdf: number[] = [];
  private model: CarrierModel | null = null;

  constructor(public capacity: number) {
    this.u = new Float64Array(capacity);
    this.e = new Float64Array(capacity);
    this.alive = new Uint8Array(capacity);
  }

  setModel(m: CarrierModel) {
    this.model = m;
    const { u, w } = m;
    this.cdf = [0];
    let acc = 0;
    for (let i = 0; i + 1 < u.length; i++) {
      acc += 0.5 * (w[i] + w[i + 1]) * (u[i + 1] - u[i]);
      this.cdf.push(acc);
    }
  }

  private at(arr: number[], x: number): number {
    const u = this.model!.u;
    if (x <= u[0]) return arr[0];
    if (x >= u[u.length - 1]) return arr[arr.length - 1];
    let lo = 0;
    let hi = u.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (u[mid] <= x) lo = mid;
      else hi = mid;
    }
    const t = (x - u[lo]) / (u[hi] - u[lo] || 1);
    return arr[lo] + t * (arr[hi] - arr[lo]);
  }

  private sample(): number {
    const m = this.model!;
    const total = this.cdf[this.cdf.length - 1];
    if (!(total > 0)) return m.u[0];
    const r = Math.random() * total;
    let lo = 0;
    let hi = this.cdf.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.cdf[mid] <= r) lo = mid;
      else hi = mid;
    }
    return m.u[lo] + Math.random() * (m.u[lo + 1] - m.u[lo]);
  }

  private spawn(i: number) {
    this.u[i] = this.sample();
    this.e[i] = -Math.log(Math.random() || 1e-9);
    this.alive[i] = 1;
  }

  step(dt: number) {
    const m = this.model;
    if (!m || m.u.length < 2) return;
    const umin = m.u[0];
    const umax = m.u[m.u.length - 1];
    const total = this.cdf[this.cdf.length - 1];
    const target = Math.round((this.capacity * total) / (umax - umin || 1));
    let count = 0;
    for (let i = 0; i < this.capacity; i++) count += this.alive[i];
    for (let i = 0; i < this.capacity && count < target; i++) {
      if (!this.alive[i]) {
        this.spawn(i);
        count++;
      }
    }
    for (let i = this.capacity - 1; i >= 0 && count > target; i--) {
      if (this.alive[i]) {
        this.alive[i] = 0;
        count--;
      }
    }
    const jitter = 0.012 * Math.sqrt(dt);
    for (let i = 0; i < this.capacity; i++) {
      if (!this.alive[i]) continue;
      let x = this.u[i] + this.at(m.v, this.u[i]) * dt + jitter * gauss();
      if (x < umin || x > umax) {
        this.spawn(i);
        continue;
      }
      // Thinning keeps the cloud's density equal to the target profile.
      if (Math.random() < 1.2 * dt && Math.random() > this.at(m.w, x)) {
        this.spawn(i);
        x = this.u[i];
      }
      this.u[i] = x;
      if (Math.random() < 0.6 * dt) this.e[i] = -Math.log(Math.random() || 1e-9);
    }
  }
}
