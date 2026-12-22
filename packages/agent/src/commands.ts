import { isKeyName, KEY_NAMES } from '@autobrowse/browser';
import { action, type Action } from './actions';

/**
 * A tiny command language for driving the browser by hand: the M0 developer console uses it,
 * and bench tasks use it to script reference solutions. It maps one line to one action.
 */

export interface CommandInfo {
  /** The first word, as typed. */
  verb: string;
  syntax: string;
  description: string;
  example: string;
}

/** Every command, for help screens, completion and syntax hints. */
export const COMMANDS: readonly CommandInfo[] = [
  { verb: 'go', syntax: 'go <url>', description: 'open a page', example: 'go wikipedia.org' },
  { verb: 'click', syntax: 'click <ref>', description: 'click element [ref]', example: 'click 3' },
  {
    verb: 'type',
    syntax: 'type <ref> <text>',
    description: 'replace the text of field [ref]',
    example: 'type 2 Lyon',
  },
  {
    verb: 'submit',
    syntax: 'submit <ref> <text>',
    description: 'type, then press Enter',
    example: 'submit 2 Lyon',
  },
  {
    verb: 'select',
    syntax: 'select <ref> <option>',
    description: 'choose an option in a drop-down list',
    example: 'select 5 France',
  },
  {
    verb: 'press',
    syntax: 'press <key>',
    description: KEY_NAMES.join(', '),
    example: 'press Enter',
  },
  {
    verb: 'scroll',
    syntax: 'scroll up|down [ref]',
    description: 'scroll the page or element [ref]',
    example: 'scroll down',
  },
  {
    verb: 'wait',
    syntax: 'wait <seconds> [text]',
    description: 'wait, or wait for text to appear',
    example: 'wait 2 Results',
  },
];

export const COMMAND_HELP = [
  ...COMMANDS.map((c) => `${c.syntax.padEnd(22)} ${c.description}`),
  `${'{ ...json }'.padEnd(22)} any action as JSON`,
].join('\n');

export class CommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommandError';
  }
}

function parseRef(value: string | undefined, command: string): number {
  const ref = Number(value?.replace(/^\[|\]$/g, ''));
  if (!value || !Number.isInteger(ref) || ref < 0) {
    throw new CommandError(`"${command}" needs an element number, like: ${command} 3`);
  }
  return ref;
}

function requireText(text: string, usage: string): string {
  if (!text) throw new CommandError(`Missing text. Usage: ${usage}`);
  return text;
}

export function parseCommand(input: string): Action {
  const line = input.trim();
  if (!line) throw new CommandError('Type a command. Try: help');

  if (line.startsWith('{')) {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      throw new CommandError('That JSON could not be parsed');
    }
    const parsed = action.safeParse(json);
    if (!parsed.success) {
      throw new CommandError(
        `Not a valid action: ${parsed.error.issues[0]?.message ?? 'unknown error'}`,
      );
    }
    return parsed.data;
  }

  const [rawVerb = '', ...rest] = line.split(/\s+/);
  const verb = rawVerb.toLowerCase();
  const restText = line.slice(rawVerb.length).trim();
  const afterRef = rest.slice(1).join(' ');

  switch (verb) {
    case 'go':
    case 'open':
    case 'nav':
    case 'navigate':
      return { type: 'navigate', url: requireText(restText, 'go <url>') };
    case 'click':
      return { type: 'click', ref: parseRef(rest[0], 'click') };
    case 'type':
      return { type: 'type', ref: parseRef(rest[0], 'type'), text: afterRef };
    case 'submit':
      return { type: 'type', ref: parseRef(rest[0], 'submit'), text: afterRef, submit: true };
    case 'select':
      return {
        type: 'select',
        ref: parseRef(rest[0], 'select'),
        value: requireText(afterRef, 'select <ref> <option>'),
      };
    case 'press': {
      const key = rest[0] ?? '';
      const match = KEY_NAMES.find((k) => k.toLowerCase() === key.toLowerCase());
      if (!match || !isKeyName(match)) {
        throw new CommandError(`Unknown key "${key}". Keys: ${KEY_NAMES.join(', ')}`);
      }
      return { type: 'press', key: match };
    }
    case 'scroll': {
      const direction = (rest[0] ?? 'down').toLowerCase();
      if (direction !== 'up' && direction !== 'down') {
        throw new CommandError('Usage: scroll up|down [ref]');
      }
      return rest[1] === undefined
        ? { type: 'scroll', direction }
        : { type: 'scroll', direction, ref: parseRef(rest[1], 'scroll') };
    }
    case 'wait': {
      const seconds = Number(rest[0]);
      if (!Number.isFinite(seconds) || seconds < 0.5 || seconds > 30) {
        throw new CommandError('Usage: wait <seconds between 0.5 and 30> [text]');
      }
      return afterRef ? { type: 'wait', seconds, text: afterRef } : { type: 'wait', seconds };
    }
    default:
      throw new CommandError(`Unknown command "${rawVerb}".\n${COMMAND_HELP}`);
  }
}
