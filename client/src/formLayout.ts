// Shared data-driven form layout helpers.
// Mirrors component_layout.py: a layout expressed as data, grouped into steps,
// with progressive disclosure (show_if) and a sweep that places any field the
// layout forgot into a final "Other settings" group so a new field can never
// silently disappear from the form.
//
// The per-form data (STEPS, LAYOUT) and the per-form renderField stay in each
// page; only the generic types and helpers live here.

export type StepDef = { key: string; label: string; hint?: string };
export type RowDef = { name: string; width: number; showIf?: string };
export type SectionDef = { key: string; step: string; title: string; hint?: string | null; rows: RowDef[] };

export interface FormLayoutConfig {
  steps: StepDef[];
  layout: SectionDef[];
}

export type StepResult = StepDef & { index: number; sections: SectionDef[] };

function fieldValue(form: any, name: string): string {
  const v = form[name];
  if (typeof v === 'boolean') return v ? '1' : '0';
  return v == null ? '' : String(v);
}

export function showIfHolds(form: any, expr?: string): boolean {
  if (!expr) return true;
  return expr.split(/\s+/).filter(Boolean).every((clause) => {
    const eq = clause.indexOf('=');
    if (eq < 0) return true;
    const name = clause.slice(0, eq);
    const vals = clause.slice(eq + 1);
    const actual = fieldValue(form, name);
    return vals.split('|').some((v) => v === actual);
  });
}

export function sectionsFor(config: FormLayoutConfig, form: any): SectionDef[] {
  const placed = new Set<string>();
  const sections: SectionDef[] = [];
  config.layout.forEach((sec, idx) => {
    const rows: RowDef[] = [];
    for (const r of sec.rows) {
      if (placed.has(r.name)) continue;
      if (!(r.name in form)) continue;
      placed.add(r.name);
      rows.push(r);
    }
    if (rows.length) sections.push({ ...sec, key: `s${idx + 1}`, rows });
  });
  const leftovers = Object.keys(form).filter((n) => !placed.has(n));
  if (leftovers.length) {
    sections.push({
      key: 'other',
      step: config.steps[config.steps.length - 1].key,
      title: 'Other settings',
      hint: null,
      rows: leftovers.map((n) => ({ name: n, width: 6 })),
    });
  }
  return sections;
}

export function stepsFor(config: FormLayoutConfig, sections: SectionDef[]): StepResult[] {
  let i = 0;
  return config.steps.map((st) => {
    const members = sections.filter((s) => s.step === st.key);
    if (!members.length) return null;
    i += 1;
    return { ...st, index: i, sections: members };
  }).filter(Boolean) as StepResult[];
}
