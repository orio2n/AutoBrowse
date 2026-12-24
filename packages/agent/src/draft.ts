import { normalizeUrl } from '@autobrowse/browser';
import { chatJson, type LlmProvider } from '@autobrowse/inference';
import { z } from 'zod';
import { gateFor } from './gates';
import { detectLanguage } from './language';
import { goalHoldsBack } from './limits';
import { normalizeDomain } from './plan';
import { variableNames } from './recording';
import { secretNames } from './secrets';
import { isValueName, type Task } from './tasks';

/**
 * Drafts (ADR-022): one sentence of the user becomes the blocks of an automation, in one question
 * to the model. Nothing runs: the user reads, corrects and saves the blocks. What the model may
 * have made up (an address, something to type) is pointed out by plain code.
 */

export type DraftBlock =
  | Task
  | { kind: 'condition'; of: string; check: 'below' | 'above'; text: string }
  | { kind: 'notify'; message: string };

export type DraftTime =
  { every: 'day'; time: string; weekdaysOnly: boolean } | { every: 'hours'; interval: number };

export interface AutomationDraft {
  name: string;
  blocks: DraftBlock[];
  /** Missing: when the user presses Run. */
  when?: DraftTime;
  /** What to look at before saving, in plain words. */
  notes: string[];
}

export const MAX_DRAFT_BLOCKS = 10;

const text = (max: number) => z.string().max(max);
const block = z.discriminatedUnion('do', [
  z.object({ do: z.literal('open'), url: text(300) }),
  z.object({
    do: z.literal('fill'),
    fields: z
      .array(z.object({ field: text(80), value: text(300) }))
      .min(1)
      .max(12),
    press_enter: z.boolean(),
  }),
  z.object({ do: z.literal('click'), what: text(120) }),
  z.object({
    do: z.literal('extract'),
    values: z
      .array(z.object({ name: text(40), what: text(160) }))
      .min(1)
      .max(8),
  }),
  z.object({
    do: z.literal('only_if'),
    value: text(40),
    is: z.enum(['below', 'above']),
    than: text(40),
  }),
  z.object({
    do: z.literal('check'),
    question: text(200),
    continue_if: z.enum(['yes', 'no']),
  }),
  z.object({ do: z.literal('summarize'), about: text(160) }),
  z.object({ do: z.literal('notify'), message: text(300) }),
]);

const draftReply = z.object({
  name: text(60),
  repeat: z.enum(['no', 'every_day', 'weekdays', 'every_hours']),
  time: text(5).describe('HH:MM, or empty'),
  hours: z.number().int(),
  blocks: z.array(block).min(1).max(MAX_DRAFT_BLOCKS),
});

const DRAFT_SCHEMA = {
  name: 'draft',
  schema: z.toJSONSchema(draftReply, { target: 'draft-7' }) as Record<string, unknown>,
};

const PROMPT = `You turn a request into a short list of blocks that a browser runs in order. Use the fewest blocks that do the job.

Blocks:
- open {url}: open a web address. The first block is always open.
- fill {fields, press_enter}: type text in a form or a search box, never to go somewhere. field: what the field is called; value: what to type, or "yes" / "no" for a box to tick. press_enter: true only for a search box.
- click {what}: click one button or link, named by its label. "Go to Billing" or "open the red chair" is a click on it, one block for each place to go through.
- extract {values}: copy information from the page. name: one short word, reused later as {{name}}; what: what to copy.
- only_if {value, is, than}: go on only if a number copied before is below or above another. value: its name, without braces.
- check {question, continue_if}: go on only if a yes-or-no question about the page gets this answer, such as "Is it in stock?". To compare numbers, use extract then only_if instead.
- summarize {about}: read the page and sum it up in a few sentences. It needs no extract before it. about: what matters, or empty.
- notify {message}: show a notification. {{previous}} is the last text found or summarized.

Also give:
- name: a title of 2 to 5 words
- repeat: "no", "every_day", "weekdays" or "every_hours", only if the request says so; time: "HH:MM" for a day, else ""; hours: the number of hours for "every_hours", else 0

Rules:
- Copy names, numbers, addresses and {{secret:...}} exactly as the request writes them.
- Never make up what to type. When the request gives it, write it; when it does not, or when it changes for each row of a file, write a name between braces such as {{email}}.
- When the request names a well-known site without its address, open its home page. To find something there, fill its search box with press_enter.
- Notify only when the request asks to be told, warned or shown something.

Example. Request: "Every morning at 8, tell me if the Lumen lamp on shop.example/lumen costs less than 30 €"
{"name":"Lumen lamp price","repeat":"every_day","time":"08:00","hours":0,"blocks":[{"do":"open","url":"https://shop.example/lumen"},{"do":"extract","values":[{"name":"price","what":"the price of the Lumen lamp"}]},{"do":"only_if","value":"price","is":"below","than":"30"},{"do":"notify","message":"The Lumen lamp now costs {{price}}"}]}

Example. Request: "Sign up each person of my file on club.example/join"
{"name":"Club sign-ups","repeat":"no","time":"","hours":0,"blocks":[{"do":"open","url":"https://club.example/join"},{"do":"fill","fields":[{"field":"Name","value":"{{name}}"},{"field":"Email","value":"{{email}}"}],"press_enter":false},{"do":"click","what":"Sign up"}]}

Example. Request: "On paper.example, go to Subscribers, open the last invoice and tell me the amount"
{"name":"Last invoice amount","repeat":"no","time":"","hours":0,"blocks":[{"do":"open","url":"https://paper.example"},{"do":"click","what":"Subscribers"},{"do":"click","what":"the last invoice"},{"do":"extract","values":[{"name":"amount","what":"the amount of the invoice"}]},{"do":"notify","message":"The last invoice is {{amount}}"}]}

Example. Request: "Every 3 hours, see if the Nova tent is available on tents.example/nova and warn me"
{"name":"Nova tent","repeat":"every_hours","time":"","hours":3,"blocks":[{"do":"open","url":"https://tents.example/nova"},{"do":"check","question":"Is the Nova tent available?","continue_if":"yes"},{"do":"notify","message":"The Nova tent is available"}]}

Example. Request: "Look up Ada Lovelace on library.example and sum up what it says"
{"name":"Ada Lovelace","repeat":"no","time":"","hours":0,"blocks":[{"do":"open","url":"https://library.example"},{"do":"fill","fields":[{"field":"Search","value":"Ada Lovelace"}],"press_enter":true},{"do":"summarize","about":"Ada Lovelace"}]}

Reply with JSON only.`;

/** Values every automation has, besides those its blocks copy and the columns of its table. */
const ALWAYS = ['previous', 'today', 'now'];

/** Ask the model for the blocks of an automation. Throws when it cannot produce any. */
export async function draftAutomation(
  request: string,
  provider: LlmProvider,
  options: { signal?: AbortSignal } = {},
): Promise<AutomationDraft> {
  const language = detectLanguage(request);
  const { value } = await chatJson(
    provider,
    {
      messages: [
        { role: 'system', content: PROMPT },
        {
          role: 'user',
          content: `Request: ${request}${
            language && language !== 'English'
              ? `\n\nWrite the name, the questions, the messages and what to copy in ${language}.`
              : ''
          }`,
        },
      ],
      jsonSchema: DRAFT_SCHEMA,
      maxTokens: 1200,
      ...(options.signal ? { signal: options.signal } : {}),
    },
    (raw) => {
      const parsed = draftReply.safeParse(raw);
      return parsed.success
        ? { ok: true, value: parsed.data }
        : {
            ok: false,
            error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
          };
    },
  );

  const notes: string[] = [];
  const blocks = holdBack(
    request,
    correct(
      request,
      value.blocks.flatMap((b) => readBlock(b)),
    ),
    notes,
  );
  if (blocks.length === 0) throw new Error('The model proposed nothing that can run');
  checkBlocks(request, blocks, notes);
  const when = readTime(value);
  return {
    name: value.name.trim(),
    blocks,
    ...(when ? { when } : {}),
    notes,
  };
}

type Reply = z.infer<typeof draftReply>;

function readTime({ repeat, time, hours }: Reply): DraftTime | undefined {
  if (repeat === 'every_hours') {
    return { every: 'hours', interval: Math.min(24, Math.max(1, hours || 1)) };
  }
  if (repeat === 'no') return undefined;
  const at = /^([01]?\d|2[0-3])[:hH]([0-5]\d)$/.exec(time.trim());
  return {
    every: 'day',
    time: at ? `${at[1]!.padStart(2, '0')}:${at[2]}` : '09:00',
    weekdaysOnly: repeat === 'weekdays',
  };
}

/** A name that can be written between braces: "Prix (€)" → "Prix". */
function valueName(raw: string): string {
  const name = raw
    .replace(/[^\p{L}\p{N} _-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim();
  return isValueName(name) ? name : 'value';
}

/** The block as the app runs it. Nothing for one that says nothing. */
function readBlock(raw: Reply['blocks'][number]): DraftBlock[] {
  switch (raw.do) {
    case 'open':
      return raw.url.trim() ? [{ kind: 'open', url: normalizeUrl(raw.url) }] : [];
    case 'fill': {
      const fields = raw.fields
        .map((f) => ({ field: f.field.trim(), value: f.value.trim() }))
        .filter((f) => f.field);
      return fields.length > 0
        ? [{ kind: 'fill', fields, ...(raw.press_enter ? { enter: true } : {}) }]
        : [];
    }
    case 'click':
      return raw.what.trim() ? [{ kind: 'click', what: raw.what.trim() }] : [];
    case 'extract': {
      const values = new Map(
        raw.values.map((v) => {
          const what = v.what.trim();
          return [valueName(v.name), what] as const;
        }),
      );
      return [
        {
          kind: 'extract',
          values: [...values].map(([name, what]) => ({ name, ...(what ? { what } : {}) })),
        },
      ];
    }
    case 'only_if': {
      const than = raw.than.trim();
      if (!than) return [];
      // Only numbers are below or above something: the rest is a question for the page.
      return /\d/.test(than)
        ? [{ kind: 'condition', of: valueName(raw.value), check: raw.is, text: than }]
        : [{ kind: 'check', question: `${raw.value}: ${than}?`, expect: 'yes' }];
    }
    case 'check':
      return raw.question.trim()
        ? [{ kind: 'check', question: raw.question.trim(), expect: raw.continue_if }]
        : [];
    case 'summarize': {
      const focus = raw.about.trim();
      return [{ kind: 'summarize', source: 'page', ...(focus ? { focus } : {}) }];
    }
    case 'notify':
      return [{ kind: 'notify', message: raw.message.trim() || '{{previous}}' }];
  }
}

const ADDRESS =
  /https?:\/\/[^\s"'<>«»“”]+|(?<![\w@.-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s"'<>«»“”]*)?/gi;

/** The addresses the request writes, whole. Not its file names. */
function addressesIn(request: string): string[] {
  return (request.match(ADDRESS) ?? [])
    .map((a) => a.replace(/[.,;:!?)\]]+$/, ''))
    .filter((a) => /^https?:/i.test(a) || !/^[^/]+\.(csv|txt|pdf|png|jpe?g|xlsx?|docx?)$/i.test(a));
}

/** An address without what does not matter: "https://www.Shop.example/" → "shop.example". */
const bare = (url: string) =>
  url
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/$/, '');

/** How many letters to change, add or remove to go from one text to the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(
        Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)),
      );
    }
    row = next;
  }
  return row[b.length]!;
}

/** Letters a small model may get wrong when it copies an address. */
const TYPOS = 3;

/**
 * The address the user wrote, when the model copied it with a mistake: a digit too many in a port
 * or an identifier opens another page. The model's own when it is not a copy.
 */
function asWritten(url: string, request: string): string {
  if (variableNames(url).length > 0) return url;
  const [closest] = addressesIn(request)
    .map((written) => ({ written, typos: distance(bare(written), bare(url)) }))
    .sort((a, b) => a.typos - b.typos);
  return closest && closest.typos <= TYPOS ? normalizeUrl(closest.written) : url;
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** Small slips of the model that have one right answer. */
function correct(request: string, blocks: readonly DraftBlock[]): DraftBlock[] {
  const emails = [...new Set(request.match(EMAIL) ?? [])];
  const copied = new Set(
    blocks.flatMap((b) => (b.kind === 'extract' ? b.values : [])).map((v) => v.name),
  );
  return blocks.map((b, i) => {
    // A summary has no name of its own: the model makes one up.
    if (b.kind === 'notify' && blocks[i - 1]?.kind === 'summarize') {
      const message = variableNames(b.message).reduce(
        (text, name) =>
          copied.has(name) || ALWAYS.includes(name)
            ? text
            : text.replaceAll(`{{${name}}}`, '{{previous}}'),
        b.message,
      );
      return { ...b, message };
    }
    if (b.kind === 'open') return { ...b, url: asWritten(b.url, request) };
    if (b.kind !== 'fill') return b;
    // Pressing Enter sends a form: the button after it would no longer be there. A search box is
    // one field, and the click after it is on a result.
    const enter = b.enter && (b.fields.length === 1 || blocks[i + 1]?.kind !== 'click');
    return {
      kind: 'fill',
      fields: b.fields.map(({ field, value }) => ({
        field,
        // The request gives the address, and the model still writes {{email}}.
        value: emails.length === 1 && /^\{\{\s*e?-?mail\s*\}\}$/i.test(value) ? emails[0]! : value,
      })),
      ...(enter ? { enter } : {}),
    };
  });
}

/** "But do not send it", and the model adds a click on Submit: the user's word wins. */
function holdBack(request: string, blocks: readonly DraftBlock[], notes: string[]): DraftBlock[] {
  if (!goalHoldsBack(request)) return [...blocks];
  return blocks.filter((b) => {
    if (b.kind !== 'click') return true;
    const target = { role: 'button', name: b.what };
    if (gateFor({ type: 'click', ref: 0 }, { target })?.kind !== 'irreversible') return true;
    notes.push(`The click on “${b.what}” was left out, because you said not to go that far.`);
    return false;
  });
}

/** Say what the user must look at: what the model added, and what is still missing. */
function checkBlocks(request: string, blocks: readonly DraftBlock[], notes: string[]): void {
  const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}@.+-]+/gu) ?? [];
  const said = new Set(wordsOf(request));
  const addresses = addressesIn(request).map(bare);
  const known = new Set(ALWAYS);
  const columns = new Set<string>();
  const use = (texts: string[]) => {
    for (const name of texts.flatMap(variableNames)) {
      if (!known.has(name.toLowerCase())) columns.add(name);
    }
  };
  if (blocks[0]?.kind !== 'open') {
    notes.push('No page to start from: add an “Open a page” block first, with its address.');
  }
  for (const b of blocks) {
    switch (b.kind) {
      case 'open': {
        use([b.url]);
        if (variableNames(b.url).length > 0 || addresses.includes(bare(b.url))) break;
        const site = normalizeDomain(b.url);
        const near = addresses.find((a) => site && normalizeDomain(a) === site);
        notes.push(
          near
            ? `Check the address ${b.url}: you wrote ${near}.`
            : `Check the address ${b.url}: you did not give it, the model proposed it.`,
        );
        break;
      }
      case 'fill':
        use(b.fields.map((f) => f.value));
        for (const { field, value } of b.fields) {
          const plain = value && !variableNames(value).length && !secretNames(value).length;
          if (plain && !/^(yes|no)$/i.test(value) && !wordsOf(value).every((w) => said.has(w))) {
            notes.push(`Check “${value}” for the field “${field}”: it is not in your description.`);
          }
        }
        break;
      case 'click':
        use([b.what]);
        break;
      case 'extract':
        for (const v of b.values) known.add(v.name.toLowerCase());
        break;
      case 'condition':
        if (!known.has(b.of.toLowerCase())) {
          notes.push(`“${b.of}” is not copied by any block: add it to a “Get information” block.`);
        }
        if (!request.includes(/\d[\d.,]*/.exec(b.text)?.[0] ?? '')) {
          notes.push(`Check the number “${b.text}”: it is not in your description.`);
        }
        break;
      case 'check':
        use([b.question]);
        break;
      case 'notify':
        use([b.message]);
        break;
    }
  }
  if (columns.size > 0) {
    const names = [...columns].map((name) => `{{${name}}}`).join(', ');
    notes.push(
      `${names} ${columns.size > 1 ? 'have' : 'has'} no value yet: write it in the block, or choose a CSV file with ${columns.size > 1 ? 'these columns' : 'this column'}.`,
    );
  }
}
