import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FILTER,
  GROUP_UNTRUSTED,
  GROUPS,
  KIND_FILTER,
  OUTCOMES,
  PROBE_FIELDS,
  PROBE_GROUPS,
  RECORD_FIELDS,
  RECORD_UNTRUSTED,
  REFUSAL_FIELDS,
  REFUSAL_GROUPS,
} from './mcp.hunt';

/**
 * The lists of names the API holds a flow-records query to, as its own source
 * spells them (`export const NAME = [ 'a', 'b' ] as const`): the fields,
 * groupings and outcomes the tools offer are the same, in the same order, the
 * kinds' filters the same names, and the tools mark at least what the API
 * marks. The kinds,
 * sorts, directions and roles each tool also lists are not compared here.
 */
function lists(...files: string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const file of files) {
    const source = readFileSync(
      resolve(__dirname, '../../../api/src', file),
      'utf8',
    );
    for (const [, name, body] of source.matchAll(
      /export const (\w+) = \[([^\]]*)\]/g,
    )) {
      if (!body.includes('...')) {
        out[name] = [...body.matchAll(/'([^']*)'/g)].map((m) => m[1]);
      }
    }
  }
  return out;
}

describe('the tools’ lists', () => {
  const api = lists(
    'flow-records/flow-query.dto.ts',
    'flow-records/flow-kinds.ts',
    'inventory/otlp.logs.ts',
  );

  it('offer the API’s fields, groupings and outcomes, in its order', () => {
    expect({
      fields: [...RECORD_FIELDS],
      probeFields: [...PROBE_FIELDS],
      refusalFields: [...REFUSAL_FIELDS],
      groups: [...GROUPS],
      probeGroups: [...PROBE_GROUPS],
      refusalGroups: [...REFUSAL_GROUPS],
      outcomes: [...OUTCOMES],
    }).toEqual({
      fields: api.FIELDS,
      probeFields: api.PROBE_FIELDS,
      refusalFields: api.REFUSAL_FIELDS,
      groups: api.GROUPS,
      probeGroups: api.PROBE_GROUPS,
      refusalGroups: api.REFUSAL_GROUPS,
      outcomes: api.OUTCOMES,
    });
  });

  it('take each flow, probe and refusal filter the API takes', () => {
    const own = new Set(api.FLOW_FILTERS);
    expect(Object.keys(FILTER).sort()).toEqual(
      [...new Set(['from', 'to', 'nodes', ...api.FLOW_FILTERS])].sort(),
    );
    expect(Object.keys(KIND_FILTER).sort()).toEqual(
      [
        'kind',
        ...new Set(
          [...api.PROBE_FILTERS, ...api.REFUSAL_FILTERS].filter(
            (f) => !own.has(f),
          ),
        ),
      ].sort(),
    );
  });

  it('mark at least every word the API marks as untrusted', () => {
    expect(RECORD_UNTRUSTED).toEqual(
      expect.arrayContaining([
        ...api.UNTRUSTED_FIELDS,
        ...api.PROBE_UNTRUSTED_FIELDS,
        ...api.REFUSAL_UNTRUSTED_FIELDS,
      ]),
    );
    expect(GROUP_UNTRUSTED).toEqual(
      expect.arrayContaining([
        ...api.UNTRUSTED_GROUPS,
        ...api.PROBE_UNTRUSTED_GROUPS,
        ...api.REFUSAL_UNTRUSTED_GROUPS,
      ]),
    );
  });
});
