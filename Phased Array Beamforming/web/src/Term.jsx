import { useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { glossary } from './glossary.js';

// Inline glossary term: <Term k="hpbw">HPBW</Term>, or <Term k="hpbw" /> for the glossary title.
// Hover-capable devices: opens on pointer hover and keyboard focus, closes on leave, blur or Esc.
// Touch devices ((hover: none) or a touch pointer): a tap toggles it; a tap outside or Esc closes.
// Only one popover is open at a time (tiny shared store below).

let openId = null;
const subs = new Set();
const setOpenId = (id) => {
  if (openId === id) return;
  openId = id;
  subs.forEach((f) => f());
};
const subscribe = (f) => { subs.add(f); return () => subs.delete(f); };
const getOpenId = () => openId;

const hoverNone = () => typeof window !== 'undefined' && window.matchMedia
  && window.matchMedia('(hover: none)').matches;

const MARGIN = 8;
const GAP = 6;

export default function Term({ k, label, children, className = '' }) {
  const entry = glossary[k];
  const uid = useId();
  const tipId = `term-tip${uid.replace(/:/g, '')}`;
  const open = useSyncExternalStore(subscribe, getOpenId, getOpenId) === uid;
  const btnRef = useRef(null);
  const tipRef = useRef(null);
  const touchRef = useRef(false); // last pointer interaction on this trigger was touch
  const timer = useRef(null);

  const touchMode = () => touchRef.current || hoverNone();
  const cancelClose = () => { clearTimeout(timer.current); timer.current = null; };
  const close = () => { cancelClose(); if (openId === uid) setOpenId(null); };
  const closeSoon = () => { cancelClose(); timer.current = setTimeout(close, 120); };
  const show = () => { cancelClose(); setOpenId(uid); };

  // Position the popover (position: fixed) from the trigger's rect; flip above/below, clamp x.
  const place = () => {
    const b = btnRef.current;
    const t = tipRef.current;
    if (!b || !t) return;
    const r = b.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    if (r.bottom < 0 || r.top > vh) { close(); return; }
    const w = t.offsetWidth;
    const h = t.offsetHeight;
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(MARGIN, Math.min(left, vw - MARGIN - w));
    const roomBelow = vh - r.bottom - GAP - MARGIN;
    const roomAbove = r.top - GAP - MARGIN;
    const below = roomBelow >= h || roomBelow >= roomAbove;
    let top = below ? r.bottom + GAP : r.top - GAP - h;
    top = Math.max(MARGIN, Math.min(top, vh - MARGIN - h));
    t.style.left = `${Math.round(left)}px`;
    t.style.top = `${Math.round(top)}px`;
    t.dataset.side = below ? 'below' : 'above';
    t.style.visibility = 'visible';
  };

  useLayoutEffect(() => {
    if (!open) return undefined;
    place();
    let raf = 0;
    const onMove = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(place); };
    const onDown = (e) => {
      if (btnRef.current?.contains(e.target) || tipRef.current?.contains(e.target)) return;
      close();
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { clearTimeout(timer.current); if (openId === uid) setOpenId(null); }, [uid]);

  if (!entry) {
    if (import.meta.env?.DEV) console.warn(`Term: no glossary entry "${k}"`);
    return <>{children ?? label ?? k}</>;
  }
  const text = children ?? label ?? entry.title;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`term${open ? ' open' : ''}${className ? ` ${className}` : ''}`}
        data-term={k}
        aria-describedby={tipId}
        aria-expanded={open}
        onPointerDown={(e) => { touchRef.current = e.pointerType === 'touch' || (e.pointerType !== 'mouse' && hoverNone()); }}
        onPointerEnter={(e) => { if (e.pointerType === 'mouse' && !hoverNone()) show(); }}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse' && !hoverNone()) closeSoon(); }}
        onFocus={() => { if (!touchMode()) show(); }}
        onBlur={() => { if (!touchMode()) closeSoon(); touchRef.current = false; }}
        onClick={(e) => {
          // Inside a <label>, don't let the click activate/focus the associated input.
          e.preventDefault();
          e.stopPropagation();
          if (touchMode()) { if (open) close(); else show(); } else show();
        }}
        onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); close(); } }}
      >
        <span className="term-text">{text}</span>
        <span className="term-i" aria-hidden="true">ⓘ</span>
      </button>
      {open ? createPortal(
        <div
          ref={tipRef}
          id={tipId}
          role="tooltip"
          className="term-tip"
          style={{ left: 0, top: 0, visibility: 'hidden' }}
          onPointerEnter={(e) => { if (e.pointerType === 'mouse') cancelClose(); }}
          onPointerLeave={(e) => { if (e.pointerType === 'mouse' && !touchMode()) closeSoon(); }}
        >
          <strong className="term-tip-title">{entry.title}</strong>
          <span className="term-tip-text">{entry.text}</span>
        </div>,
        document.body,
      ) : null}
    </>
  );
}
