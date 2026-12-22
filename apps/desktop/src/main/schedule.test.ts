import { describe, expect, it } from 'vitest';
import { nextRun, parseTime, scheduleProblem } from './schedule';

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

  it('skips the days that are not chosen', () => {
    // Monday to Friday only; from Friday evening, the next run is Monday morning.
    const weekdays = { every: 'day' as const, times: ['08:30'], days: [1, 2, 3, 4, 5] };
    expect(local(nextRun(weekdays, new Date(2026, 11, 25, 20, 0)))).toBe('Mon 28 08:30');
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

  it('runs once, then never again', () => {
    const once = { every: 'once' as const, at: '2026-12-24T09:00' };
    expect(local(nextRun(once, tuesday))).toBe('Thu 24 09:00');
    expect(nextRun(once, new Date(2026, 11, 24, 9, 0))).toBeNull();
  });
});

describe('schedule checks', () => {
  it('reads times and explains mistakes', () => {
    expect(parseTime('8:05')).toBe(485);
    expect(parseTime('24:00')).toBeNull();
    expect(scheduleProblem({ every: 'day', times: [], days: [] })).toMatch(/at least one time/);
    expect(scheduleProblem({ every: 'minutes', interval: 1 })).toMatch(/5 to 720/);
    expect(scheduleProblem({ every: 'once', at: 'tomorrow' })).toMatch(/date and a time/);
    expect(scheduleProblem({ every: 'day', times: ['07:00'], days: [1] })).toBeNull();
  });
});
