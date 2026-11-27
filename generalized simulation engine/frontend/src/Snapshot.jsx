import React from "react";

/** Fixed snapshot at t = 0 with labeled bodies and coordinate values, for the visual check. */
export default function Snapshot({ info, frames }) {
  const pts = Object.fromEntries(Object.entries(frames.positions).map(([k, v]) => [k, v[0]]));
  const linked = new Set((info.render.links || []).flatMap((l) => [l.a, l.b]));
  const shown = info.points.filter((p) => p.kind === "body" || p.kind === "rigid" || linked.has(p.name));
  const xs = shown.map((p) => pts[p.name][0]);
  const ys = shown.map((p) => pts[p.name][1]);
  const minx = Math.min(...xs); const maxx = Math.max(...xs);
  const miny = Math.min(...ys); const maxy = Math.max(...ys);
  const span = Math.max(maxx - minx, maxy - miny, 0.2);
  const pad = span * 0.25;
  const vb = [minx - pad, -(maxy + pad), maxx - minx + 2 * pad, maxy - miny + 2 * pad];
  const W = (x) => x;
  const H = (y) => -y;
  const r = span / 40;
  return (
    <div className="snapshot">
      <svg viewBox={vb.join(" ")} role="img" aria-label="Snapshot of the initial configuration">
        <line x1={vb[0]} x2={vb[0] + vb[2]} y1={0} y2={0} className="axis" strokeWidth={span / 400} />
        <line y1={vb[1]} y2={vb[1] + vb[3]} x1={0} x2={0} className="axis" strokeWidth={span / 400} />
        {(info.render.links || []).map((l, i) => (
          <line key={i} x1={W(pts[l.a][0])} y1={H(pts[l.a][1])} x2={W(pts[l.b][0])} y2={H(pts[l.b][1])}
            className={`link ${l.kind}`} strokeWidth={l.kind === "rod" ? span / 150 : span / 300} />
        ))}
        {shown.map((p) => {
          const st = (info.render.bodies || {})[p.name];
          const isBody = p.kind === "body" || p.kind === "rigid";
          return (
            <g key={p.name}>
              <circle cx={W(pts[p.name][0])} cy={H(pts[p.name][1])} r={isBody ? r : r / 2.5}
                fill={isBody ? (st ? st.color : "#4f8cff") : "currentColor"} />
              <text x={W(pts[p.name][0]) + r * 1.3} y={H(pts[p.name][1]) - r * 0.6} fontSize={span / 16} className="label">
                {p.name}
              </text>
            </g>
          );
        })}
      </svg>
      <table className="coord-table">
        <tbody>
          {info.coordinates.map((c) => {
            const v = frames.q[c.name][0];
            const val = c.unit === "rad" ? `${v.toFixed(3)} rad (${((v * 180) / Math.PI).toFixed(1)}°)` : `${v.toFixed(3)} ${c.unit}`;
            return (
              <tr key={c.name}><td className="mono">{c.name}</td><td>{val}</td><td className="muted">{c.desc}</td></tr>
            );
          })}
        </tbody>
      </table>
      <p className="muted small">y is up; angles are measured from the downward vertical. 3D scenes are projected onto the x–y plane.</p>
    </div>
  );
}
