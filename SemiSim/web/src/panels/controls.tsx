// Small, consistent form controls with units and glossary tooltips.
import { useState, type ReactNode } from 'react';
import { GLOSSARY } from './glossary';
import { sci } from '../physics/format';

export function Term({ k, children }: { k: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const text = GLOSSARY[k];
  if (!text) return <>{children ?? k}</>;
  return (
    <span className="term" tabIndex={0} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}>
      {children ?? k}
      {open && <span className="term-pop" role="tooltip">{text}</span>}
    </span>
  );
}

interface SliderProps {
  label: ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  format?: (v: number) => string;
  onChange: (v: number) => void;
  testId?: string;
}

export function Slider({ label, value, min, max, step = 0.01, unit, format, onChange, testId }: SliderProps) {
  return (
    <label className="ctl">
      <span className="ctl-head">
        <span className="ctl-label">{label}</span>
        <span className="ctl-value">
          {format ? format(value) : value}
          {unit ? <span className="unit"> {unit}</span> : null}
        </span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} data-testid={testId} />
    </label>
  );
}

/** Slider on a log10 scale (doping, lifetimes). */
export function LogSlider({ label, value, min, max, unit, onChange, testId }: Omit<SliderProps, 'step' | 'format'>) {
  const lv = Math.log10(value);
  return (
    <label className="ctl">
      <span className="ctl-head">
        <span className="ctl-label">{label}</span>
        <span className="ctl-value">
          {sci(value)}
          {unit ? <span className="unit"> {unit}</span> : null}
        </span>
      </span>
      <input
        type="range"
        min={Math.log10(min)}
        max={Math.log10(max)}
        step={0.05}
        value={lv}
        onChange={(e) => onChange(+(10 ** +e.target.value).toPrecision(2))}
        data-testid={testId}
      />
    </label>
  );
}

export function Segmented<T extends string>({ value, options, onChange, testId }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; testId?: string }) {
  return (
    <div className="seg" role="radiogroup" data-testid={testId}>
      {options.map((o) => (
        <button key={o.value} role="radio" aria-checked={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ label, value, onChange, testId }: { label: ReactNode; value: boolean; onChange: (v: boolean) => void; testId?: string }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      <span className="toggle-track">
        <span className="toggle-thumb" />
      </span>
      <span>{label}</span>
    </label>
  );
}

export function Section({ title, children, right }: { title: ReactNode; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head">
        <h3>{title}</h3>
        {right}
      </div>
      <div className="section-body">{children}</div>
    </section>
  );
}

/** "V_GS" → V<sub>GS</sub> */
export function Sym({ s }: { s: string }) {
  const i = s.indexOf('_');
  if (i < 0) return <>{s}</>;
  return (
    <>
      {s.slice(0, i)}
      <sub>{s.slice(i + 1)}</sub>
    </>
  );
}
