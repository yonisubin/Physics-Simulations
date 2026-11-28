import { useId } from 'react';

export function Slider({ label, value, onChange, min, max, step = 1, unit = '', format }) {
  const id = useId();
  const shown = format ? format(value) : `${value}${unit}`;
  return (
    <div className="ctl">
      <label htmlFor={id}>
        <span>{label}</span>
        <output htmlFor={id}>{shown}</output>
      </label>
      <input id={id} type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

export function Select({ label, value, onChange, options }) {
  const id = useId();
  return (
    <div className="ctl">
      <label htmlFor={id}><span>{label}</span></label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </div>
  );
}

export function Toggle({ label, checked, onChange }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function Segmented({ value, onChange, options, label }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v}
          className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

export function Group({ title, children }) {
  return (
    <fieldset className="group">
      <legend>{title}</legend>
      {children}
    </fieldset>
  );
}

export function Metric({ label, value, unit, warn, hint }) {
  return (
    <div className={`metric${warn ? ' warn' : ''}`} title={hint}>
      <div className="m-label">{label}</div>
      <div className="m-value">{value ?? '–'}{value != null && unit ? <small> {unit}</small> : null}</div>
    </div>
  );
}

export function Timing({ state }) {
  const { ms, rtt, busy, error } = state;
  return (
    <div className="timing" aria-live="polite">
      {error ? <span className="err">Error: {error}</span> : (
        <>
          <span>Python {ms != null ? `${ms.toFixed(1)} ms` : '…'}</span>
          <span>round trip {rtt != null ? `${rtt.toFixed(1)} ms` : '…'}</span>
          {busy ? <span className="busy">computing</span> : null}
        </>
      )}
    </div>
  );
}

export const fmt = (x, d = 1) => (x == null || Number.isNaN(x) ? null : Number(x).toFixed(d));
