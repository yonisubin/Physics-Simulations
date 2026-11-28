// Shared canvas plumbing: device-pixel-ratio sizing, resize observation,
// theme variables.
import { useCallback, useEffect, useRef } from 'react';

const varCache = new Map<string, string>();
let varCacheTheme = '';

/** Read a CSS custom property from :root (cached per theme). */
export function cssVar(name: string): string {
  const theme = document.documentElement.dataset.theme ?? '';
  if (theme !== varCacheTheme) {
    varCache.clear();
    varCacheTheme = theme;
  }
  let v = varCache.get(name);
  if (v === undefined) {
    v = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
    varCache.set(name, v);
  }
  return v;
}

export function clearVarCache() {
  varCache.clear();
}

export type DrawFn = (ctx: CanvasRenderingContext2D, width: number, height: number) => void;

/** Canvas that tracks its container size and redraws through `draw`. */
export function useCanvas(draw: DrawFn) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const frame = useRef(0);

  const paint = useCallback(() => {
    const c = canvasRef.current;
    const w = wrapRef.current;
    if (!c || !w) return;
    const dpr = window.devicePixelRatio || 1;
    const width = w.clientWidth;
    const height = w.clientHeight;
    if (width === 0 || height === 0) return;
    if (c.width !== Math.round(width * dpr) || c.height !== Math.round(height * dpr)) {
      c.width = Math.round(width * dpr);
      c.height = Math.round(height * dpr);
      c.style.width = `${width}px`;
      c.style.height = `${height}px`;
    }
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    drawRef.current(ctx, width, height);
  }, []);

  const redraw = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(paint);
  }, [paint]);

  useEffect(() => {
    const w = wrapRef.current;
    if (!w) return;
    const ro = new ResizeObserver(() => redraw());
    ro.observe(w);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, [redraw]);

  return { canvasRef, wrapRef, redraw, paintNow: paint };
}
