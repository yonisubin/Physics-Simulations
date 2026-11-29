import { compileOrThrow } from '../../src/compile';
import { ViewOptions, defaultCollapsed, defaultViewOptions } from '../../src/layout/graph';
import { Netlist } from '../../src/synth/netlist';
import { example } from './util';

/** The layout test set: every example, flat, plus hierarchical ones collapsed. */
export function layoutCases(): { name: string; nl: Netlist; view: ViewOptions }[] {
  const files = ['full_adder.v', 'ripple4.v', 'mux4.v', 'seg7.v', 'counter.v', 'traffic.v', 'hazard.v', 'alu8.v', 'adder8.v', 'pipeline.v'];
  const out: { name: string; nl: Netlist; view: ViewOptions }[] = [];
  for (const f of files) {
    const nl = compileOrThrow(example(f));
    out.push({ name: f, nl, view: defaultViewOptions() });
    if (nl.hierarchy.children.length) {
      const v = defaultViewOptions();
      v.collapsed = defaultCollapsed(nl);
      out.push({ name: f + ' (collapsed)', nl, view: v });
    }
  }
  return out;
}
