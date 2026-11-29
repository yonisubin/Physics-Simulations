import { useId } from 'react';
import Term from './Term.jsx';
import { termFor, shortText } from './glossary.js';

// Label with an automatic glossary Term: explicit `term` key wins, `term={false}` disables,
// otherwise the label text is looked up in LABEL_TERMS (case-insensitive).
export function TermLabel({ label, term }) {
  const k = term === false ? null : (term || termFor(label));
  return k ? <Term k={k}>{label}</Term> : <>{label}</>;
}

// One-line muted help under a select / segmented control for the current option.
function OptionHelp({ value, options, optionTerms, help }) {
  if (help) {
    const node = help(value);
    return node ? <p className="help">{node}</p> : null;
  }
  const opt = options.find(([v]) => String(v) === String(value));
  if (!opt) return null;
  const k = (optionTerms && optionTerms[opt[0]]) || termFor(opt[1]);
  if (!k) return null;
  return <p className="help"><Term k={k}>{opt[1]}</Term>: {shortText(k)}</p>;
}

export function Slider({ label, term, value, onChange, min, max, step = 1, unit = '', format }) {
  const id = useId();
  const shown = format ? format(value) : `${value}${unit}`;
  return (
    <div className="ctl">
      <label htmlFor={id}>
        <span><TermLabel label={label} term={term} /></span>
        <output htmlFor={id}>{shown}</output>
      </label>
      <input id={id} type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

export function Select({ label, term, value, onChange, options, optionTerms, help }) {
  const id = useId();
  return (
    <div className="ctl">
      <label htmlFor={id}><span><TermLabel label={label} term={term} /></span></label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
      <OptionHelp value={value} options={options} optionTerms={optionTerms} help={help} />
    </div>
  );
}

export function Toggle({ label, term, checked, onChange }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span><TermLabel label={label} term={term} /></span>
    </label>
  );
}

export function Segmented({ value, onChange, options, label, term, optionTerms, help }) {
  const id = useId();
  return (
    <div className="ctl">
      {label ? <div className="seg-label" id={id}><TermLabel label={label} term={term} /></div> : null}
      <div className="segmented" role="radiogroup" aria-labelledby={label ? id : undefined}>
        {options.map(([v, text]) => (
          <button key={v} type="button" role="radio" aria-checked={value === v}
            className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{text}</button>
        ))}
      </div>
      <OptionHelp value={value} options={options} optionTerms={optionTerms} help={help} />
    </div>
  );
}

export function Group({ title, term, children }) {
  return (
    <fieldset className="group">
      <legend><TermLabel label={title} term={term} /></legend>
      {children}
    </fieldset>
  );
}

export function Metric({ label, term, value, unit, warn, hint }) {
  return (
    <div className={`metric${warn ? ' warn' : ''}`}>
      <div className="m-label"><TermLabel label={label} term={term} /></div>
      <div className="m-value" title={hint}>{value ?? '–'}{value != null && unit ? <small> {unit}</small> : null}</div>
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
