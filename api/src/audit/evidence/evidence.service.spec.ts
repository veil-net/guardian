import { ConfigService } from '@nestjs/config';

import { CATALOGUE } from '../catalogue';
import { EvidenceService } from './evidence.service';

describe('the evidence registry', () => {
  const none = {} as never;
  const registry = (configured: boolean) =>
    new EvidenceService(
      none,
      none,
      { configured } as never,
      none,
      none,
      none,
      none,
      none,
      none,
      new ConfigService({}),
    );
  const service = registry(true);

  it('makes every item the catalogue names', () => {
    const items = service.items();
    expect(items.map((i) => i.id)).toEqual(CATALOGUE.evidence.map((e) => e.id));
    expect(items.every((i) => i.available)).toBe(true);
    // Keycloak's two records only once the guardian-audit client is set up.
    expect(
      registry(false)
        .items()
        .filter((i) => !i.available)
        .map((i) => i.id),
    ).toEqual(['sign-ins', 'keycloak-changes']);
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
