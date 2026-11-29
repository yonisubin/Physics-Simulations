import { useEffect } from 'react';
import { useStore } from '../state/store';
import { LESSONS, applyLessonStep } from './lessons';
import { applyPreset } from '../panels/Header';

export function LessonPanel() {
  const lesson = useStore((s) => s.lesson);
  const info = useStore((s) => s.results.info);
  const set = useStore((s) => s.set);
  const def = lesson ? LESSONS.find((l) => l.id === lesson.id) : null;
  const step = def && lesson ? def.steps[lesson.step] : null;
  useEffect(() => {
    if (lesson) applyLessonStep(lesson.id, lesson.step, applyPreset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lesson?.id, lesson?.step]);
  // Highlights depend on the device geometry, so apply them once results exist.
  useEffect(() => {
    if (step?.highlight && info) set({ highlight: step.highlight(info) });
  }, [step, info, set]);
  if (!def || !lesson || !step) return null;
  const k = lesson.step;
  const n = def.steps.length;
  return (
    <div className="lesson" role="dialog" aria-label={def.title} data-testid="lesson-panel">
      <div className="lesson-head">
        <span className="lesson-kicker">Lesson · {def.title}</span>
        <button className="btn ghost icon" aria-label="Close lesson" onClick={() => set({ lesson: null, highlight: null, playing: false })}>
          ✕
        </button>
      </div>
      <h3>{step.title}</h3>
      <p>{step.text}</p>
      <div className="lesson-foot">
        <div className="dots">
          {def.steps.map((_, i) => (
            <span key={i} className={i === k ? 'on' : ''} />
          ))}
        </div>
        <button className="btn" disabled={k === 0} onClick={() => set({ lesson: { ...lesson, step: k - 1 } })}>
          Back
        </button>
        {k < n - 1 ? (
          <button className="btn primary" onClick={() => set({ lesson: { ...lesson, step: k + 1 } })} data-testid="lesson-next">
            Next
          </button>
        ) : (
          <button className="btn primary" onClick={() => set({ lesson: null, highlight: null, playing: false })}>
            Done
          </button>
        )}
      </div>
    </div>
  );
}
