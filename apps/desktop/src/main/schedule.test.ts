import { describe, expect, it } from 'vitest';
import { nextRun } from './schedule';

// Local times: Tuesday 22 December 2026, 10:15.
const tuesday = new Date(2026, 11, 22, 10, 15, 0);
const local = (d: Date | null) =>
  d
    ? `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    : null;

describe('nextRun', () => {
  it('runs every day at the chosen times', () => {
    const schedule = { every: 'day' as const, times: ['18:00', '08:30'], days: [] };
    expect(local(nextRun(schedule, tuesday))).toBe('Tue 22 18:00');
    expect(local(nextRun(schedule, new Date(2026, 11, 22, 18, 0)))).toBe('Wed 23 08:30');
  });

  it('runs every few hours, or minutes, on round times', () => {
    expect(local(nextRun({ every: 'hours', interval: 3, minute: 0 }, tuesday))).toBe(
      'Tue 22 12:00',
    );
    expect(
      local(nextRun({ every: 'hours', interval: 6, minute: 30 }, new Date(2026, 11, 22, 23, 0))),
    ).toBe('Wed 23 00:30');
    expect(local(nextRun({ every: 'minutes', interval: 15 }, tuesday))).toBe('Tue 22 10:30');
  });
});
