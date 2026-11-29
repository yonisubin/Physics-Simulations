// Left panel: device schematic, parameters, physical models, temperature.
import { useStore } from '../state/store';
import type { DeviceKind, DeviceState, DiodeParams, MosParams, MosfetParams } from '../state/params';
import { LogSlider, Section, Segmented, Slider, Term, Toggle } from './controls';

function useUpdate<K extends DeviceKind>(k: K) {
  const set = useStore((s) => s.set);
  return (patch: Partial<DeviceState[K]['params']>) => {
    const d = useStore.getState().devices;
    set({ devices: { ...d, [k]: { ...d[k], params: { ...d[k].params, ...patch } } } });
  };
}

export function Schematic({ device }: { device: DeviceKind }) {
  const bias = useStore((s) => s.bias[s.device]);
  const mf = useStore((s) => s.devices.mosfet.sweep);
  const sign = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)} V`;
  if (device === 'diode')
    return (
      <svg viewBox="0 0 260 74" className="schematic" aria-label="p-n diode schematic">
        <rect x="24" y="18" width="106" height="38" className="sc-p" />
        <rect x="130" y="18" width="106" height="38" className="sc-n" />
        <rect x="12" y="14" width="12" height="46" rx="2" className="sc-metal" />
        <rect x="236" y="14" width="12" height="46" rx="2" className="sc-metal" />
        <text x="77" y="42" className="sc-lbl hole">p</text>
        <text x="183" y="42" className="sc-lbl electron">n</text>
        <text x="18" y="10" className="sc-small">anode {sign(bias)}</text>
        <text x="242" y="72" className="sc-small" textAnchor="end">cathode 0 V</text>
      </svg>
    );
  if (device === 'moscap')
    return (
      <svg viewBox="0 0 260 74" className="schematic" aria-label="MOS capacitor schematic">
        <rect x="12" y="14" width="34" height="46" rx="2" className="sc-metal" />
        <rect x="46" y="14" width="18" height="46" className="sc-ox" />
        <rect x="64" y="14" width="172" height="46" className="sc-p" />
        <rect x="236" y="14" width="12" height="46" rx="2" className="sc-metal" />
        <text x="29" y="41" className="sc-lbl">G</text>
        <text x="55" y="70" className="sc-small" textAnchor="middle">SiO₂</text>
        <text x="150" y="42" className="sc-lbl hole">p-Si</text>
        <text x="12" y="10" className="sc-small">gate {sign(bias)}</text>
        <text x="248" y="72" className="sc-small" textAnchor="end">body 0 V</text>
      </svg>
    );
  const vds = mf.mode === 'transfer' ? mf.vds_fixed : bias;
  return (
    <svg viewBox="0 0 260 92" className="schematic" aria-label="MOSFET schematic">
      <rect x="10" y="30" width="240" height="50" className="sc-p" />
      <path d="M10 30 h62 q10 0 10 10 v6 q0 10 -10 10 h-62z" className="sc-n" />
      <path d="M250 30 h-62 q-10 0 -10 10 v6 q0 10 10 10 h62z" className="sc-n" />
      <rect x="72" y="24" width="116" height="6" className="sc-ox" />
      <rect x="80" y="12" width="100" height="12" rx="2" className="sc-metal" />
      <rect x="14" y="24" width="40" height="6" rx="1" className="sc-metal" />
      <rect x="206" y="24" width="40" height="6" rx="1" className="sc-metal" />
      <rect x="10" y="80" width="240" height="6" rx="1" className="sc-metal" />
      <text x="130" y="9" className="sc-small" textAnchor="middle">gate {sign(mf.mode === 'transfer' ? bias : mf.vgs_family[0])}</text>
      <text x="34" y="20" className="sc-small" textAnchor="middle">S 0 V</text>
      <text x="226" y="20" className="sc-small" textAnchor="middle">D {sign(vds)}</text>
      <text x="36" y="48" className="sc-lbl electron">n⁺</text>
      <text x="224" y="48" className="sc-lbl electron">n⁺</text>
      <text x="130" y="62" className="sc-lbl hole">p-substrate</text>
    </svg>
  );
}

function DiodePanel() {
  const p = useStore((s) => s.devices.diode.params);
  const up = useUpdate('diode');
  const set = (patch: Partial<DiodeParams>) => up(patch);
  return (
    <>
      <Section title="Doping">
        <LogSlider label={<><Term k="N_A">N_A</Term> (p side)</>} value={p.na} min={1e14} max={1e19} unit="cm⁻³" onChange={(v) => set({ na: v })} testId="na" />
        <LogSlider label={<><Term k="N_D">N_D</Term> (n side)</>} value={p.nd} min={1e14} max={1e19} unit="cm⁻³" onChange={(v) => set({ nd: v })} testId="nd" />
        <Segmented
          value={p.profile}
          onChange={(v) => set({ profile: v })}
          options={[
            { value: 'abrupt', label: 'Abrupt' },
            { value: 'linear', label: 'Linearly graded' },
          ]}
        />
        {p.profile === 'linear' && <Slider label="Grading width" value={p.grade_um} min={0.02} max={1} step={0.01} unit="µm" onChange={(v) => set({ grade_um: v })} />}
      </Section>
      <Section title="Geometry & recombination">
        <Slider label="Device length" value={p.length_um} min={0.5} max={20} step={0.1} unit="µm" onChange={(v) => set({ length_um: v, junction_um: Math.min(v * 0.9, Math.max(v * 0.1, p.junction_um * (v / p.length_um))) })} />
        <Slider label="Junction position" value={p.junction_um} min={p.length_um * 0.1} max={p.length_um * 0.9} step={0.01} unit="µm" onChange={(v) => set({ junction_um: v })} />
        <LogSlider label={<>Lifetime <Term k="τ">τ</Term></>} value={p.tau} min={1e-10} max={1e-5} unit="s" onChange={(v) => set({ tau: v })} testId="tau" />
      </Section>
    </>
  );
}

function MosPanel() {
  const p = useStore((s) => s.devices.moscap.params);
  const set = useUpdate('moscap');
  return (
    <>
      <Section title="Gate stack">
        <Slider label={<>Oxide <Term k="t_ox">t_ox</Term></>} value={p.tox_nm} min={2} max={100} step={0.5} unit="nm" onChange={(v) => set({ tox_nm: v })} testId="tox" />
        <Segmented<MosParams['gate']>
          value={p.gate}
          onChange={(v) => set({ gate: v })}
          options={[
            { value: 'n_poly', label: 'n⁺ poly' },
            { value: 'p_poly', label: 'p⁺ poly' },
            { value: 'metal', label: 'Metal' },
          ]}
        />
        {p.gate === 'metal' && <Slider label="Work function Φ_m" value={p.workfunction_ev} min={4} max={5.3} step={0.01} unit="eV" onChange={(v) => set({ workfunction_ev: v })} />}
        <Slider label={<>Fixed charge <Term k="Q_f">Q_f</Term></>} value={p.qf_cm2 / 1e11} min={-10} max={10} step={0.1} unit="×10¹¹ cm⁻²" onChange={(v) => set({ qf_cm2: v * 1e11 })} />
      </Section>
      <Section title="Substrate">
        <Segmented<MosParams['substrate']>
          value={p.substrate}
          onChange={(v) => set({ substrate: v })}
          options={[
            { value: 'p', label: 'p-type' },
            { value: 'n', label: 'n-type' },
          ]}
        />
        <LogSlider label="Doping" value={p.doping} min={1e14} max={1e18} unit="cm⁻³" onChange={(v) => set({ doping: v })} testId="mos-doping" />
      </Section>
    </>
  );
}

function MosfetPanel() {
  const p = useStore((s) => s.devices.mosfet.params);
  const set = useUpdate('mosfet');
  const up = (patch: Partial<MosfetParams>) => set(patch);
  return (
    <>
      <Section title="Geometry">
        <Slider label={<>Channel length <Term k="L">L</Term></>} value={p.channel_length_um} min={0.1} max={3} step={0.05} unit="µm" onChange={(v) => up({ channel_length_um: v })} testId="lch" />
        <Slider label={<>Oxide <Term k="t_ox">t_ox</Term></>} value={p.tox_nm} min={2} max={50} step={0.5} unit="nm" onChange={(v) => up({ tox_nm: v })} />
        <Slider label={<>Junction depth <Term k="x_j">x_j</Term></>} value={p.junction_depth_um} min={0.03} max={0.3} step={0.01} unit="µm" onChange={(v) => up({ junction_depth_um: v })} />
        <Slider label="Width W" value={p.width_um} min={0.1} max={100} step={0.1} unit="µm" onChange={(v) => up({ width_um: v })} />
      </Section>
      <Section title="Doping & gate">
        <LogSlider label="Substrate N_A" value={p.substrate_doping} min={1e15} max={1e18} unit="cm⁻³" onChange={(v) => up({ substrate_doping: v })} />
        <LogSlider label={<><Term k="S/D">S/D</Term> peak N_D</>} value={p.sd_doping} min={1e18} max={1e21} unit="cm⁻³" onChange={(v) => up({ sd_doping: v })} />
        <Segmented<MosfetParams['gate']>
          value={p.gate}
          onChange={(v) => up({ gate: v })}
          options={[
            { value: 'n_poly', label: 'n⁺ poly' },
            { value: 'p_poly', label: 'p⁺ poly' },
            { value: 'metal', label: 'Metal' },
          ]}
        />
        {p.gate === 'metal' && <Slider label="Work function Φ_m" value={p.workfunction_ev} min={4} max={5.3} step={0.01} unit="eV" onChange={(v) => up({ workfunction_ev: v })} />}
      </Section>
    </>
  );
}

function ModelsPanel() {
  const m = useStore((s) => s.models);
  const t = useStore((s) => s.temperature);
  const device = useStore((s) => s.device);
  const set = useStore((s) => s.set);
  return (
    <Section title="Physics models">
      <Toggle label={<><Term k="Caughey–Thomas">Doping-dependent mobility</Term></>} value={m.mobility === 'doping_dependent'} onChange={(v) => set({ models: { ...m, mobility: v ? 'doping_dependent' : 'constant' } })} />
      {device === 'mosfet' && <Toggle label={<Term k="v_sat">Velocity saturation</Term>} value={m.velocity_saturation} onChange={(v) => set({ models: { ...m, velocity_saturation: v } })} />}
      <Toggle label={<><Term k="SRH">SRH recombination</Term></>} value={m.srh} onChange={(v) => set({ models: { ...m, srh: v } })} />
      <Toggle label={<Term k="Auger">Auger recombination</Term>} value={m.auger} onChange={(v) => set({ models: { ...m, auger: v } })} />
      <Slider label={<>Temperature <Term k="T">T</Term></>} value={t} min={250} max={400} step={5} unit="K" onChange={(v) => set({ temperature: v })} testId="temperature" />
    </Section>
  );
}

export function Sidebar() {
  const device = useStore((s) => s.device);
  return (
    <aside className="sidebar" data-testid="sidebar">
      <div className="card schematic-card">
        <Schematic device={device} />
      </div>
      {device === 'diode' && <DiodePanel />}
      {device === 'moscap' && <MosPanel />}
      {device === 'mosfet' && <MosfetPanel />}
      <ModelsPanel />
    </aside>
  );
}
