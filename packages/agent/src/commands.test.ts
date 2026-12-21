import { describe, expect, it } from 'vitest';
import { CommandError, parseCommand } from './commands';

describe('parseCommand', () => {
  it('maps each command to its action', () => {
    expect(parseCommand('go example.com')).toEqual({ type: 'navigate', url: 'example.com' });
    expect(parseCommand('click 3')).toEqual({ type: 'click', ref: 3 });
    expect(parseCommand('click [3]')).toEqual({ type: 'click', ref: 3 });
    expect(parseCommand('type 7 hello  world')).toEqual({
      type: 'type',
      ref: 7,
      text: 'hello world',
    });
    expect(parseCommand('submit 7 cats')).toEqual({
      type: 'type',
      ref: 7,
      text: 'cats',
      submit: true,
    });
    expect(parseCommand('select 4 United Kingdom')).toEqual({
      type: 'select',
      ref: 4,
      value: 'United Kingdom',
    });
    expect(parseCommand('press enter')).toEqual({ type: 'press', key: 'Enter' });
    expect(parseCommand('scroll up')).toEqual({ type: 'scroll', direction: 'up' });
    expect(parseCommand('scroll down 12')).toEqual({ type: 'scroll', direction: 'down', ref: 12 });
    expect(parseCommand('wait 2 Results')).toEqual({ type: 'wait', seconds: 2, text: 'Results' });
    expect(parseCommand('{"type":"click","ref":5}')).toEqual({ type: 'click', ref: 5 });
  });

  it('explains mistakes', () => {
    expect(() => parseCommand('click')).toThrow(CommandError);
    expect(() => parseCommand('click me')).toThrow(/element number/);
    expect(() => parseCommand('press F5')).toThrow(/Unknown key/);
    expect(() => parseCommand('wait 99')).toThrow(/between 0.5 and 30/);
    expect(() => parseCommand('dance 3')).toThrow(/Unknown command/);
    expect(() => parseCommand('{"type":"hover"}')).toThrow(/Not a valid action/);
  });
});
