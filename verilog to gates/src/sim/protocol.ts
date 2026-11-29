import { DelayLibrary } from '../synth/gates';
import { Netlist } from '../synth/netlist';
import { DelayModel, TimingViolation } from './event';
import { Hazard } from './glitch';

export type ToWorker =
  | { type: 'init'; netlist: Netlist; delays: DelayLibrary; model: DelayModel; overrides: [number, number][] }
  | { type: 'config'; delays?: DelayLibrary; model?: DelayModel; overrides?: [number, number][] }
  /** Drive inputs now; analyze = also report hazards for this change. */
  | { type: 'setInputs'; values: Record<string, string>; analyze: boolean }
  /** Advance simulated time to `until` (ps), or settle completely when null. */
  | { type: 'advance'; until: number | null }
  /** Falling edge now, rising edge after half a period (events are left for `advance`). */
  | { type: 'clockEdge'; name: string; level: 0 | 1 }
  | { type: 'reset' };

export type HazardReport = Hazard & { filtered: boolean };

export type FromWorker =
  | {
      type: 'state';
      now: number;
      values: Uint8Array;
      pending: number;
      nextEvent: number | null;
      /** New transitions since the last report (parallel arrays). */
      txNet: Int32Array;
      txTime: Float64Array;
      txValue: Uint8Array;
      violations: TimingViolation[];
      hazards: HazardReport[] | null;
      glitching: number[] | null;
      evaluations: number;
    }
  | { type: 'error'; message: string };
