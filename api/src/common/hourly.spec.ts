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
});
