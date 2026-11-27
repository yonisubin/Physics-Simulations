import React, { useState } from "react";

const LABELS = { units: "Units", energy: "Energy", limits: "Limiting cases", rank: "Degrees of freedom", visual: "Visual" };
const ORDER = ["units", "energy", "limits", "rank", "visual"];
const ICON = { pass: "✓", warn: "!", fail: "✕", skip: "–", pending: "?" };

export default function Badges({ checks, onVisual }) {
  const [open, setOpen] = useState(null);
  if (!checks) return null;
  return (
    <div className="badges">
      {ORDER.filter((k) => checks[k]).map((k) => {
        const c = checks[k];
        return (
          <div key={k} className={`badge ${c.status}`}>
            <button className="badge-head" onClick={() => setOpen(open === k ? null : k)} aria-expanded={open === k}>
              <span className="badge-icon" aria-hidden="true">{ICON[c.status]}</span>
              <span className="badge-name">{LABELS[k]}</span>
              <span className="badge-status">{c.status}</span>
            </button>
            {open === k && (
              <div className="badge-body">
                <p>{c.summary}</p>
                {k === "visual" && (
                  <div className="row">
                    <button onClick={() => onVisual("pass")}>Matches my picture</button>
                    <button onClick={() => onVisual("fail")}>Doesn't match</button>
                  </div>
                )}
                {c.details && Object.keys(c.details).length > 0 && (
                  <details><summary>Details</summary><pre>{JSON.stringify(c.details, null, 2)}</pre></details>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
