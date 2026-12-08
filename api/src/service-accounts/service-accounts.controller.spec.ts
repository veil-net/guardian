import { Readable } from 'node:stream';

import { ServiceAccountsController } from './service-accounts.controller';
import type { ServiceAccountsService } from './service-accounts.service';

describe('ServiceAccountsController', () => {
  it('streams service-account lifecycle events as CSV via GET /service-accounts/events.csv', () => {
    const csv = Readable.from(['at,actor,action\n']);
    const eventsCsv = jest.fn(() => csv);
    const service = {
      eventsCsv,
    } as unknown as ServiceAccountsService;

    const controller = new ServiceAccountsController(service);
    const file = controller.eventsCsv({});

    expect(eventsCsv).toHaveBeenCalledTimes(1);
    expect(file).toBeDefined();
  });
});
