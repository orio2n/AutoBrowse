import type { Schedule } from '../shared/ipc';

/**
 * Schedules of workflows (M4 scheduler), in the machine's local time. Pure functions, so the
 * scheduler's timing is unit-tested without waiting.
 */

/** "08:30" → minutes after midnight, or null. */
export function parseTime(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

/** "2026-12-24T09:00" (local) → Date, or null. */
export function parseLocalDateTime(text: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi] = match.map(Number) as number[];
  const date = new Date(y!, mo! - 1, d!, h!, mi!, 0, 0);
  return Number.isNaN(date.getTime()) ? null : date;
}

function atMinutes(day: Date, minutes: number): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes, 0, 0);
}

/** The first time strictly after `after` that the schedule fires, or null if it never will. */
export function nextRun(schedule: Schedule, after: Date): Date | null {
  switch (schedule.every) {
    case 'day': {
      const times = schedule.times
        .map(parseTime)
        .filter((t): t is number => t !== null)
        .sort((a, b) => a - b);
      if (times.length === 0) return null;
      const days = schedule.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
      for (let offset = 0; offset <= 7; offset++) {
        const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset);
        if (days.length > 0 && !days.includes(day.getDay())) continue;
        for (const minutes of times) {
          const candidate = atMinutes(day, minutes);
          if (candidate > after) return candidate;
        }
      }
      return null;
    }
    case 'hours': {
      const interval = Math.min(24, Math.max(1, Math.round(schedule.interval)));
      const minute = Math.min(59, Math.max(0, Math.round(schedule.minute)));
      // Every `interval` hours counted from midnight, at `minute` past the hour.
      for (let offset = 0; offset <= 2; offset++) {
        const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset);
        for (let hour = 0; hour < 24; hour += interval) {
          const candidate = atMinutes(day, hour * 60 + minute);
          if (candidate > after) return candidate;
        }
      }
      return null;
    }
    case 'minutes': {
      const interval = Math.min(720, Math.max(5, Math.round(schedule.interval)));
      // Multiples of `interval` minutes from midnight, so runs land on round times.
      for (let offset = 0; offset <= 1; offset++) {
        const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset);
        for (let minutes = 0; minutes < 24 * 60; minutes += interval) {
          const candidate = atMinutes(day, minutes);
          if (candidate > after) return candidate;
        }
      }
      return null;
    }
    case 'once': {
      const at = parseLocalDateTime(schedule.at);
      return at && at > after ? at : null;
    }
  }
}

/** Check a schedule from the UI; returns a readable problem, or null when it is fine. */
export function scheduleProblem(schedule: Schedule): string | null {
  switch (schedule.every) {
    case 'day':
      if (schedule.times.length === 0) return 'Add at least one time of day';
      if (schedule.times.some((t) => parseTime(t) === null)) return 'Times look like 08:30';
      return null;
    case 'hours':
      return schedule.interval >= 1 && schedule.interval <= 24 ? null : 'Every 1 to 24 hours';
    case 'minutes':
      return schedule.interval >= 5 && schedule.interval <= 720 ? null : 'Every 5 to 720 minutes';
    case 'once':
      return parseLocalDateTime(schedule.at) ? null : 'Choose a date and a time';
  }
}
