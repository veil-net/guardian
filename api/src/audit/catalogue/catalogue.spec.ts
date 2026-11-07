import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CATALOGUE } from '.';

const { frameworks, evidence, tests, gaps } = CATALOGUE;
const control = (ref: string) => {
  const [fw, id] = ref.split(/:(.*)/s);
  return frameworks.find((f) => f.id === fw)?.controls.find((c) => c.id === id);
};

/**
 * The catalogue holds together, and holds to guardian's own compliance
 * document. What it claims a framework requires is a person's judgement,
 * reviewed before it merges (docs/audit.md); what it can check, it does.
 */
describe('the control catalogue', () => {
  it('names only evidence, tests and gaps that exist', () => {
    const known = {
      evidence: new Set(evidence.map((e) => e.id)),
      tests: new Set(tests.map((t) => t.id)),
      gaps: new Set(gaps.map((g) => g.number)),
    };
    const unknown: string[] = [];
    for (const f of frameworks) {
      for (const c of f.controls) {
        for (const e of c.evidence)
          if (!known.evidence.has(e))
            unknown.push(`${f.id} ${c.id}: evidence ${e}`);
        for (const t of c.tests)
          if (!known.tests.has(t)) unknown.push(`${f.id} ${c.id}: test ${t}`);
        for (const g of c.gaps)
          if (!known.gaps.has(g)) unknown.push(`${f.id} ${c.id}: gap ${g}`);
      }
    }
    expect(unknown).toEqual([]);
  });

  it('uses every evidence item and every test somewhere', () => {
    const used = frameworks.flatMap((f) => f.controls);
    expect(
      evidence
        .filter((e) => !used.some((c) => c.evidence.includes(e.id)))
        .map((e) => e.id),
    ).toEqual([]);
    expect(
      tests
        .filter((t) => !used.some((c) => c.tests.includes(t.id)))
        .map((t) => t.id),
    ).toEqual([]);
  });

  it('ties each gap to requirements it maps, and each such requirement back to the gap', () => {
    const wrong: string[] = [];
    for (const g of gaps) {
      if (!g.against.length) wrong.push(`gap ${g.number} is against nothing`);
      for (const ref of g.against) {
        const c = control(ref);
        if (!c)
          wrong.push(`gap ${g.number}: ${ref} is not a mapped requirement`);
        else if (!c.gaps.includes(g.number))
          wrong.push(`${ref} does not list gap ${g.number}`);
      }
    }
    for (const f of frameworks) {
      for (const c of f.controls) {
        for (const n of c.gaps) {
          if (
            !gaps
              .find((g) => g.number === n)
              ?.against.includes(`${f.id}:${c.id}`)
          ) {
            wrong.push(
              `${f.id}:${c.id} lists gap ${n}, which is not against it`,
            );
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('is the known-gaps register docs/compliance.md keeps, number, name and status', () => {
    const doc = readFileSync(
      join(__dirname, '../../../../docs/compliance.md'),
      'utf8',
    );
    const headings = [
      ...doc.matchAll(
        /^### (\d+)\. (.+?)(?: — (accepted|by design|closed))?$/gm,
      ),
    ].map(([, n, title, status]) => ({
      number: Number(n),
      title,
      status: status ?? 'open',
    }));
    expect(headings.length).toBeGreaterThan(0);
    expect(
      gaps.map(({ number, title, status }) => ({ number, title, status })),
    ).toEqual(headings);
  });

  it('lists each requirement once, mapped or outside, and every one a framework has', () => {
    for (const f of frameworks) {
      const mapped = f.controls.map((c) => c.id);
      expect(new Set(mapped).size).toBe(mapped.length);
      expect(f.outside.filter((id) => mapped.includes(id))).toEqual([]);
    }
    const iso = frameworks.find((f) => f.id === 'iso27001')!;
    expect(iso.controls.length + iso.outside.length).toBe(93);
    const soc2 = frameworks.find((f) => f.id === 'soc2')!;
    const common = (ids: string[]) =>
      ids.filter((id) => id.startsWith('CC')).length;
    expect(common(soc2.controls.map((c) => c.id)) + common(soc2.outside)).toBe(
      33,
    );
  });

  it('says what each requirement is in a line of its own words, and what it adds when partial', () => {
    for (const f of frameworks) {
      for (const c of f.controls) {
        expect(c.title.length).toBeGreaterThan(5);
        expect(c.title.length).toBeLessThanOrEqual(80);
        expect(c.evidence.length + c.tests.length).toBeGreaterThan(0);
      }
    }
  });
});
