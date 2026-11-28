// Mirrors the serde types in semisim-core/src/api.rs and device/mod.rs.

export type Biases = Record<string, number>;

export interface DeviceInfo {
  kind: 'diode' | 'moscap' | 'mosfet';
  dim: 1 | 2;
  nx: number;
  ny: number;
  x_um: number[];
  y_um: number[];
  regions: number[]; // 0 semi, 1 oxide, 2 void
  contacts: { name: string; kind: 'ohmic' | 'gate'; nodes: number[] }[];
  net_doping: number[];
  junctions: number[];
  analytic: Record<string, number>;
  current_unit: string;
  band_gap: number;
  vt: number;
  ni: number;
}

export interface Residuals {
  poisson: number;
  electron: number;
  hole: number;
  update_norm: number;
  history: number[];
}

export interface PointMeta {
  index: number;
  curve: number;
  biases: Biases;
  converged: boolean;
  iterations: number;
  bias_steps: number;
  method: string;
  message: string;
  residuals: Residuals;
  terminal_currents: Record<string, number>;
  scalars: Record<string, number>;
}

export const FIELD_NAMES = [
  'psi', 'phi_n', 'phi_p', 'n', 'p', 'ec', 'ev', 'ei', 'efn', 'efp', 'rho', 'ex', 'ey',
  'jn_x', 'jn_y', 'jp_x', 'jp_y', 'jn_drift', 'jn_diff', 'jp_drift', 'jp_diff', 'r',
] as const;
export type FieldName = (typeof FIELD_NAMES)[number];
export type Fields = Record<FieldName, Float64Array>;

export interface BiasPoint {
  meta: PointMeta;
  fields: Fields | null;
}

export interface SimulationRequest {
  device: Record<string, unknown> & { type: string };
  mesh?: { density?: number; subdivide?: number };
  models?: { mobility?: 'constant' | 'doping_dependent'; velocity_saturation?: boolean; srh?: boolean; auger?: boolean };
  temperature_k?: number;
  sweep:
    | { type: 'operating_point'; biases: Biases }
    | { type: 'sweep'; contact: string; start: number; stop: number; steps: number; fixed?: Biases }
    | { type: 'family'; outer_contact: string; outer_values: number[]; contact: string; start: number; stop: number; steps: number; fixed?: Biases };
  solver?: Record<string, unknown>;
  include_fields?: boolean;
}

export interface Convergence {
  converged: boolean;
  iterations: number;
  update_norm: number;
  residuals: [number, number, number];
  history: number[];
  bias_steps: number;
  method: string;
  message: string;
}
