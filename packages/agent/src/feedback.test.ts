import type { SnapshotElement } from '@autobrowse/browser';
import { describe, expect, it } from 'vitest';
import { correctAction, describeChange, relevantPassages } from './feedback';

const element = (role: string, name: string, checked?: boolean): SnapshotElement => ({
  ref: 2,
  role,
  name,
  backendNodeId: 1,
  ...(checked === undefined ? {} : { checked }),
});
const type = (text: string) => ({ type: 'type', ref: 2, text }) as const;

describe('correctAction', () => {
  it('turns text written into a box into the click it stands for', () => {
    const box = element('checkbox', 'Email notifications', true);
    for (const text of ['false', 'no', 'off', '']) {
      expect(correctAction(type(text), box)).toEqual({
        kind: 'run',
        action: { type: 'click', ref: 2 },
      });
    }
  });

  it('does nothing when the box is already as asked', () => {
    const box = element('switch', 'Dark mode', true);
    expect(correctAction({ type: 'select', ref: 2, value: 'on' }, box).kind).toBe('nothing');
  });

  it('explains what it cannot translate', () => {
    expect(correctAction(type('weekly'), element('checkbox', 'News', false))).toMatchObject({
      kind: 'refuse',
      message: expect.stringContaining('It is off (unchecked) now') as string,
    });
    expect(correctAction(type('Save'), element('button', 'Save')).kind).toBe('refuse');
  });
});

describe('describeChange', () => {
  const page = (...lines: string[]) => ['Page: To-do — http://t/', ...lines].join('\n');

  it('says what appeared, and what left', () => {
    const before = page('[1] checkbox "Water" (unchecked)', '[2] button "Delete Call"');
    const after = page('[1] checkbox "Water" (checked, focused)', 'text "Call was deleted"');
    expect(describeChange(before, after)).toBe(
      'the page now shows: checkbox "Water" (checked); text "Call was deleted". no longer shown: button "Delete Call"',
    );
  });
});

describe('relevantPassages', () => {
  it('finds the part of a long text that answers, not the first that looks like it', () => {
    const filler = Array.from({ length: 60 }, (_, i) => `Chapter ${i}. ${'words '.repeat(60)}`);
    const text = [
      'The admin console listens on port 9020.',
      ...filler,
      'The server listens on port 8417 by default.',
      ...filler,
    ].join('\n');
    const found = relevantPassages(text, 'default port the server listens on', 3000);
    expect(found.length).toBeLessThanOrEqual(3000);
    expect(found).toContain('8417');
  });
});
