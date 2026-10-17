import { pathBudget } from './realm.chain';

/**
 * The delegation budget, against anchor's arithmetic (`narrow` in
 * `internal/realm/realm.go`), which is what refuses to sign past it.
 */
describe('pathBudget', () => {
  it('is the last pathLen when nothing above left less', () => {
    // genesis → traveller's realm (7) → this guardian at tier2 (1)
    expect(pathBudget([7, 1])).toBe(1);
    expect(pathBudget([6, 0])).toBe(0);
  });

  it('is never more than a link above left, less the levels spent', () => {
    // A guardian signed pathLen 5 beneath a realm that allowed only 1 more
    // level has none left, whatever its own link says.
    expect(pathBudget([1, 5])).toBe(0);
    expect(pathBudget([3, 7, 7])).toBe(1);
  });

  it('counts down from seven below the genesis', () => {
    expect(pathBudget([255])).toBe(6);
    expect(pathBudget([])).toBe(7);
    expect(pathBudget(new Array<number>(9).fill(255))).toBe(0);
  });
});
