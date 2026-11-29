// Guided lessons (FR-25): short scripted walkthroughs. Each step can load a
// preset, move the bias, choose views and highlight a region; the text
// explains what to look at.
import { useStore, type AppState } from '../state/store';
import type { DeviceInfo } from '../physics/types';

export interface LessonStep {
  title: string;
  text: string;
  preset?: string;
  bias?: number;
  patch?: Partial<AppState>;
  curve?: number;
  highlight?: (info: DeviceInfo) => { x0: number; x1: number; label: string } | null;
  play?: boolean;
}

export interface Lesson {
  id: string;
  title: string;
  summary: string;
  steps: LessonStep[];
}

const junction = (w: number, label: string) => (info: DeviceInfo) => {
  const xj = info.junctions[0] ?? 0;
  return { x0: xj - w, x1: xj + w, label };
};

export const LESSONS: Lesson[] = [
  {
    id: 'builtin',
    title: 'Where does the built-in potential come from?',
    summary: 'Diffusion vs. drift at an unbiased p-n junction.',
    steps: [
      {
        title: 'A junction at rest',
        preset: 'diode',
        bias: 0,
        patch: { view1d: 'bands', showParticles: true },
        text: 'Holes (rings) fill the p side, electrons (dots) the n side. With no bias, the Fermi level E_F is perfectly flat: the device is in equilibrium and no current flows.',
      },
      {
        title: 'The bands bend',
        highlight: junction(0.15, 'depletion region'),
        text: 'Electrons diffused into the p side and holes into the n side, leaving fixed ionized dopants behind. Their charge creates an electric field and the bands bend by the built-in potential qV_bi ≈ 0.8 eV — the barrier label on the diagram.',
      },
      {
        title: 'Two huge currents that cancel',
        patch: { view1d: 'carriers' },
        text: 'Densities change by more than ten orders of magnitude across a fraction of a micron. Switch the profile panel to “drift / diffusion”: the electron drift and diffusion currents are each large inside the junction, but they cancel exactly. That balance is what sets V_bi = V_T ln(N_A N_D / n_i²).',
      },
    ],
  },
  {
    id: 'bias',
    title: 'Forward and reverse bias',
    summary: 'Quasi-Fermi levels split; the barrier rises or falls.',
    steps: [
      {
        title: 'Reverse bias',
        preset: 'diode',
        bias: -2,
        patch: { view1d: 'bands' },
        text: 'At −2 V the barrier grows by 2 eV and the depletion region widens. The electron and hole quasi-Fermi levels separate, but they stay flat in the neutral regions: almost no current flows.',
      },
      {
        title: 'Forward bias',
        bias: 0.6,
        text: 'At +0.6 V the barrier drops by 0.6 eV. E_Fn and E_Fp split by qV across the junction, and electrons are injected into the p side (and holes into the n side). Watch the particles drift across: that is the diode current.',
      },
      {
        title: 'An exponential I–V curve',
        bias: -0.5,
        play: true,
        text: 'Press play (or drag the bias slider) to sweep. On a log scale the forward current is a straight line: every 60 mV of bias raises it ten times (the Shockley law, dashed). Every point on the curve is linked to the band diagram above.',
      },
    ],
  },
  {
    id: 'ideality',
    title: 'Ideality factor: 1 or 2?',
    summary: 'Recombination in the depletion region vs. diffusion.',
    steps: [
      {
        title: 'A leaky diode',
        preset: 'leaky-diode',
        bias: 0.2,
        highlight: junction(0.3, 'recombination happens here'),
        text: 'This diode has a 1 ns lifetime. At low forward bias electrons and holes meet inside the depletion region and recombine through traps (SRH). That current grows as exp(qV/2kT): ideality n ≈ 2. The readout under the I–V curve shows the local n.',
      },
      {
        title: 'Diffusion takes over',
        bias: 0.6,
        text: 'At higher bias the minority carriers injected into the neutral regions dominate. They diffuse and recombine there, giving exp(qV/kT): ideality → 1. The two dashed curves are the textbook limits; the simulation captures the transition automatically.',
      },
    ],
  },
  {
    id: 'mos',
    title: 'MOS capacitor: accumulation → inversion',
    summary: 'How a gate controls the silicon surface.',
    steps: [
      {
        title: 'Accumulation',
        preset: 'moscap',
        bias: -2,
        patch: { view1d: 'bands' },
        text: 'A negative gate pulls holes to the surface: the bands bend up, the surface is even more p-type, and the capacitance equals the oxide capacitance C_ox.',
      },
      {
        title: 'Depletion',
        bias: -0.4,
        text: 'Past flat band the gate pushes holes away and leaves negative acceptor ions: a depletion layer forms (shaded). The capacitance drops because charge now responds deeper in the silicon.',
      },
      {
        title: 'Inversion',
        bias: 1.5,
        text: 'Above threshold the bands bend so far (qψ_s ≈ 2φ_F) that electrons become the majority at the surface: an inversion layer, a few nanometres thick. The depth axis is stretched so you can see it. At low frequency these electrons respond and C returns to C_ox; at high frequency they cannot, and C stays at its minimum.',
      },
    ],
  },
  {
    id: 'turn-on',
    title: 'How the gate turns a transistor on',
    summary: 'Watch the inversion channel form as V_GS rises.',
    steps: [
      {
        title: 'Off',
        preset: 'mosfet',
        patch: { field2d: 'logn', cutline: null },
        text: 'The MOSFET sweep runs in the background, one bias point at a time. Below threshold the p-type region under the gate separates the n⁺ source and drain: electrons (bright) stay in the source and drain.',
      },
      {
        title: 'Subthreshold',
        bias: 0.25,
        text: 'As V_GS rises, the gate lowers the barrier between source and channel. Current grows exponentially — see the straight line on the log transfer curve, about 80 mV per decade here.',
      },
      {
        title: 'On',
        bias: 1.5,
        text: 'Above threshold a thin electron layer connects source and drain: the inversion channel. Streamlines show electron flow; the cutline panel shows the band diagram from gate to substrate, just like the MOS capacitor.',
      },
    ],
  },
  {
    id: 'saturation',
    title: 'Why does the drain current saturate?',
    summary: 'Pinch-off and velocity saturation in the output characteristics.',
    steps: [
      {
        title: 'Linear region',
        preset: 'mosfet-output',
        bias: 0.2,
        curve: 2,
        patch: { field2d: 'logn' },
        text: 'At small V_DS the channel is uniform and the transistor behaves like a gate-controlled resistor: I_D rises linearly with V_DS. (This preset uses doping-dependent mobility and velocity saturation.)',
      },
      {
        title: 'Pinch-off',
        bias: 2,
        curve: 2,
        patch: { field2d: 'logn' },
        text: 'At large V_DS the gate-to-channel voltage near the drain falls below threshold: the channel thins and pinches off there. Electrons are swept across the high-field pinch-off region, and the current stops growing — saturation. Switch the cutline to “Source → drain” to see the potential drop pile up near the drain.',
      },
      {
        title: 'Compare with the square law',
        bias: 1.2,
        curve: 2,
        text: 'The dashed lines are the long-channel square law. The simulation saturates earlier and lower because carriers cannot go faster than about 10⁷ cm/s (velocity saturation) and mobility falls with doping.',
      },
    ],
  },
];

export function applyLessonStep(id: string, k: number, applyPreset: (p: string) => void) {
  const lesson = LESSONS.find((l) => l.id === id);
  const step = lesson?.steps[k];
  if (!step) return;
  if (step.preset) applyPreset(step.preset);
  const s = useStore.getState();
  const patch: Partial<AppState> = { ...(step.patch ?? {}), highlight: null, playing: !!step.play };
  if (step.bias !== undefined) {
    patch.bias = { ...s.bias, [s.device]: step.bias };
    patch.follow = false;
  }
  if (step.curve !== undefined) patch.curve = step.curve;
  useStore.setState(patch);
}
