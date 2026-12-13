import { Logger } from '@nestjs/common';

import { everyHour, HOUR_MS } from './hourly';

describe('everyHour', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('runs the job now and every hour after, until stopped', () => {
    const job = jest.fn().mockResolvedValue(undefined);
    const hourly = everyHour(job);
    expect(job).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(HOUR_MS);
    expect(job).toHaveBeenCalledTimes(2);
    hourly.stop();
    jest.advanceTimersByTime(3 * HOUR_MS);
    expect(job).toHaveBeenCalledTimes(2);
  });

  it('logs a job that fails, rather than leaving its rejection unhandled, and runs it again the next hour', async () => {
    const logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const job = jest.fn().mockRejectedValue(new Error('the database is gone'));
    const hourly = everyHour(job);
    await Promise.resolve();
    await Promise.resolve();
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining('the database is gone'),
    );
    jest.advanceTimersByTime(HOUR_MS);
    expect(job).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    await Promise.resolve();
    expect(logged).toHaveBeenCalledTimes(2);
    hourly.stop();
    logged.mockRestore();
  });
});
