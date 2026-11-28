import { useEffect, useRef, useState } from 'react';
import Plotly from 'plotly.js-dist-min';

// Read the CSS colour tokens so plots follow light/dark mode.
function readTheme() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name) => cs.getPropertyValue(name).trim();
  return {
    surface: v('--surface'),
    text: v('--text'),
    muted: v('--text-muted'),
    grid: v('--grid'),
    s1: v('--series-1'),
    s2: v('--series-2'),
    s3: v('--series-3'),
    neutral: v('--series-neutral'),
    good: v('--good'),
    bad: v('--bad'),
    // sequential single-hue ramp for heatmaps (low -> high)
    seq: [0, 1, 2, 3, 4].map((i) => [i / 4, v(`--seq-${i}`)]),
  };
}

export function useTheme() {
  const [theme, setTheme] = useState(readTheme);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setTheme(readTheme());
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return theme;
}

export function baseLayout(theme, extra = {}) {
  const axis = {
    gridcolor: theme.grid,
    zerolinecolor: theme.grid,
    linecolor: theme.grid,
    tickcolor: theme.grid,
    color: theme.muted,
    automargin: true,
  };
  return {
    paper_bgcolor: theme.surface,
    plot_bgcolor: theme.surface,
    font: { family: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif', size: 12, color: theme.text },
    margin: { l: 52, r: 12, t: 28, b: 44 },
    hovermode: 'x unified',
    hoverlabel: { bgcolor: theme.surface, bordercolor: theme.grid, font: { color: theme.text } },
    legend: { orientation: 'h', x: 0, y: 1.02, yanchor: 'bottom', bgcolor: 'rgba(0,0,0,0)' },
    ...extra,
    xaxis: { ...axis, ...(extra.xaxis || {}) },
    yaxis: { ...axis, ...(extra.yaxis || {}) },
  };
}

const CONFIG = { responsive: true, displaylogo: false, modeBarButtonsToRemove: ['lasso2d', 'select2d'] };

export default function Plot({ data, layout, height = 340, label }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!ref.current) return;
    Plotly.react(ref.current, data, { ...layout, height, autosize: true }, CONFIG);
  }, [data, layout, height]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => { if (el.data) Plotly.Plots.resize(el); });
    ro.observe(el);
    return () => { ro.disconnect(); Plotly.purge(el); };
  }, []);
  return <div className="plot" ref={ref} style={{ height }} role="img" aria-label={label} />;
}
