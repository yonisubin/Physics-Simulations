import React, { useMemo } from "react";
import katex from "katex";

function Tex({ tex, block = true }) {
  const html = useMemo(() => katex.renderToString(tex, { displayMode: block, throwOnError: false }), [tex, block]);
  return <div className="tex" dangerouslySetInnerHTML={{ __html: html }} />;
}

export default function Equations({ latex }) {
  if (!latex) return null;
  return (
    <div className="equations">
      <h3>Lagrangian</h3>
      <Tex tex={`T = ${latex.T}`} />
      <Tex tex={`V = ${latex.V}`} />
      <Tex tex={`L = T - V`} />
      {latex.rayleigh && <Tex tex={`\\mathcal{F} = ${latex.rayleigh}`} />}
      <h3>Equations of motion</h3>
      {latex.equations.map((e, i) => <Tex key={i} tex={e} />)}
      <h3>Mass matrix</h3>
      <Tex tex={`M(q) = ${latex.mass_matrix}`} />
      {latex.conserved.length > 0 && <h3>Conserved quantities</h3>}
      {latex.conserved.map((c) => (
        <div key={c.name}>
          <Tex tex={c.latex} />
          <div className="muted small">{c.reason}</div>
        </div>
      ))}
    </div>
  );
}
