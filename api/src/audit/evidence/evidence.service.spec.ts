import { ConfigService } from '@nestjs/config';

import { CATALOGUE } from '../catalogue';
import { EvidenceService } from './evidence.service';

describe('the evidence registry', () => {
  const none = {} as never;
  const service = new EvidenceService(
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    new ConfigService({}),
  );

  it('makes every item the catalogue names, and says which it cannot', () => {
    const items = service.items();
    expect(items.map((i) => i.id)).toEqual(CATALOGUE.evidence.map((e) => e.id));
    expect(items.filter((i) => !i.available).map((i) => i.id)).toEqual([
      'access-review',
    ]);
    const producers = Object.keys(
      (service as unknown as { producers: object }).producers,
    ).sort();
    expect(producers).toEqual(CATALOGUE.evidence.map((e) => e.id).sort());
  });

  it('refuses an item there is no such thing as', async () => {
    await expect(
      service.produce('nothing', { realmIds: ['r'] }),
    ).rejects.toThrow('There is no evidence item nothing');
  });
});
