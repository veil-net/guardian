import { grantsOf, pathBudget } from './realm.chain';

/**
 * The delegation budget, against anchor's arithmetic (`narrow` in
 * `internal/realm/realm.go`), which is what refuses to sign past it.
 */
describe('pathBudget', () => {
  it('is the last pathLen when nothing above left less', () => {
    // genesis → traveller's realm (7) → this guardian (pathLen 1)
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

describe('grantsOf', () => {
  const TELEMETRY = 1n << 16n;
  const SUBNETS = 1n << 17n;
  const BLOCK = 1n << 18n;
  const TAINT = 1n << 19n;
  const POLICY = 1n << 20n;
  const DATA = 1n << 21n;
  const ALL = 1n << 63n;

  it.each([
    ['telemetry', TELEMETRY],
    ['subnets', SUBNETS],
    ['block', BLOCK],
    ['taint', TAINT],
    ['policy', POLICY],
    ['data', DATA],
  ] as const)('reads the individual %s bit', (power, bit) => {
    const grants = grantsOf([bit]);
    expect(grants[power]).toBe(true);
    for (const [other] of [
      ['telemetry'],
      ['subnets'],
      ['block'],
      ['taint'],
      ['policy'],
      ['data'],
    ] as const) {
      if (other !== power) expect(grants[other]).toBe(false);
    }
  });

  it('treats ALL as granting every power', () => {
    expect(grantsOf([ALL])).toEqual({
      telemetry: true,
      block: true,
      taint: true,
      subnets: true,
      policy: true,
      data: true,
    });
  });

  it('intersects powers across delegation links', () => {
    expect(grantsOf([ALL, TELEMETRY | POLICY | DATA])).toEqual({
      telemetry: true,
      block: false,
      taint: false,
      subnets: false,
      policy: true,
      data: true,
    });
    expect(grantsOf([POLICY | DATA, DATA])).toEqual({
      telemetry: false,
      block: false,
      taint: false,
      subnets: false,
      policy: false,
      data: true,
    });
  });

  it('fails closed for empty links, zero caps, and unknown reserved bits', () => {
    const NONE = {
      telemetry: false,
      block: false,
      taint: false,
      subnets: false,
      policy: false,
      data: false,
    };
    expect(grantsOf([])).toEqual(NONE);
    expect(grantsOf([0n])).toEqual(NONE);
    expect(grantsOf([ALL, 0n])).toEqual(NONE);
    expect(grantsOf([1n << 22n])).toEqual(NONE);
  });
});
