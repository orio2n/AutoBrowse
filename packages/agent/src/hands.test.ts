import type {
  BrowserDriver,
  PageSnapshot,
  PointerState,
  PointerSurface,
  PointTarget,
} from '@autobrowse/browser';
import type { ChatRequest, LlmProvider } from '@autobrowse/inference';
import { describe, expect, it } from 'vitest';
import { decisionJsonSchema } from './actions';
import { runGoal } from './agent';
import { gestureSucceeded, newPageText, pressGuard, type Hands, type HandsResult } from './hands';
import { renderTurn } from './prompts';

/** The `gesture` action: offered only with hands, gated like a click, reported back to the model. */

function fakePage(targets: Record<string, PointTarget> = {}): BrowserDriver & PointerSurface {
  const snapshot: PageSnapshot = {
    url: 'http://test.local/',
    title: 'Slider',
    text: 'Page: Slider — http://test.local/\nheading 1 "Volume"\nslider "Volume" value="10"',
    elements: new Map(),
    tokens: 20,
  };
  return {
    navigate: async () => undefined,
    snapshot: async () => snapshot,
    click: async () => undefined,
    type: async () => undefined,
    select: async () => undefined,
    press: async () => undefined,
    scroll: async () => undefined,
    waitForText: async () => true,
    highlight: async () => undefined,
    element: () => undefined,
    currentUrl: async () => 'http://test.local/',
    viewportSize: async () => ({ width: 800, height: 600 }),
    captureJpeg: async () => new Uint8Array(),
    pointer: async (_state: PointerState) => undefined,
    showCursor: async () => undefined,
    describePoint: async (x, y) => targets[`${x},${y}`] ?? null,
  };
}

/** Replies with the given decisions in order, and records each prompt. */
function scriptedModel(decisions: object[]): LlmProvider & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  return {
    id: 'script',
    label: 'Script',
    model: 'script',
    requests,
    chat: async (request) => {
      requests.push(request);
      const next = decisions[Math.min(requests.length - 1, decisions.length - 1)];
      return { content: JSON.stringify(next), durationMs: 1, model: 'script' };
    },
    listModels: async () => [],
  };
}

function fakeHands(result: Partial<HandsResult> = {}): Hands & { instructions: string[] } {
  const instructions: string[] = [];
  return {
    name: 'Fake hands',
    instructions,
    perform: async (instruction) => {
      instructions.push(instruction);
      return {
        how: 'released',
        message: 'Dexter clicked at (400, 300) (1.2 s).',
        presses: [{ point: { x: 400, y: 300 }, button: 'left' }],
        seconds: 1.2,
        ...result,
      };
    },
  };
}

const gesture = (instruction: string) => ({
  progress: 'Nothing yet',
  thought: 'The slider has no number I can type into.',
  action: { type: 'gesture', instruction },
});
const done = { progress: 'Volume set', thought: 'Done.', action: { type: 'done', result: 'ok' } };

describe('the gesture action', () => {
  it('is offered in the schema and the prompt only when hands are available', () => {
    expect(JSON.stringify(decisionJsonSchema())).not.toContain('gesture');
    expect(JSON.stringify(decisionJsonSchema({ gesture: true }))).toContain('gesture');
    const turn = { goal: 'g', page: 'p', history: [] };
    expect(renderTurn(turn)[0]!.content).not.toContain('gesture');
    expect(renderTurn({ ...turn, gesture: true })[0]!.content).toContain('- gesture {instruction}');
  });

  it('hands the instruction to the hands and reports the outcome to the model', async () => {
    const hands = fakeHands();
    const model = scriptedModel([gesture('Drag the volume slider to the middle'), done]);
    const result = await runGoal({
      goal: 'Set the volume to 50',
      driver: fakePage(),
      provider: model,
      hands,
      confirm: async () => true,
    });
    expect(result.status).toBe('done');
    expect(hands.instructions).toEqual(['Drag the volume slider to the middle']);
    expect(result.history[0]).toMatchObject({
      description: 'Gesture: Drag the volume slider to the middle',
      ok: true,
    });
    expect(model.requests[1]!.messages[1]!.content).toContain('Dexter clicked at (400, 300)');
    expect(JSON.stringify(model.requests[0]!.jsonSchema)).toContain('gesture');
  });

  it('asks the user first when the instruction names something irreversible', async () => {
    const hands = fakeHands();
    const asked: string[] = [];
    const result = await runGoal({
      goal: 'Delete my account',
      driver: fakePage(),
      provider: scriptedModel([gesture('Click the Delete account button'), done]),
      hands,
      confirm: async (request) => {
        asked.push(request.gate.kind);
        return false;
      },
    });
    expect(asked).toEqual(['irreversible']);
    expect(hands.instructions).toEqual([]);
    expect(result.history[0]?.message).toMatch(/refused/);
  });

  it('without hands, refuses a gesture the model sends anyway', async () => {
    const result = await runGoal({
      goal: 'Set the volume',
      driver: fakePage(),
      provider: scriptedModel([gesture('Drag the slider'), done]),
      confirm: async () => true,
    });
    expect(result.history[0]).toMatchObject({ ok: false });
    expect(result.history[0]?.message).toMatch(/No mouse model/);
  });
});

describe('pressGuard', () => {
  const page = fakePage({
    '10,10': { role: 'button', name: 'Delete account' },
    '20,20': { role: 'link', name: 'Docs', href: 'https://elsewhere.example/docs' },
    '30,30': { role: 'button', name: 'Next' },
  });

  it('refuses presses a click would need approval for, unless the gesture was approved', async () => {
    const guard = pressGuard(page, { approved: false, allowedDomains: ['test.local'] });
    expect(await guard({ x: 30, y: 30, button: 'left' })).toEqual({
      allow: true,
      label: 'button "Next"',
    });
    const refused = await guard({ x: 10, y: 10, button: 'left' });
    expect(refused).toMatchObject({ allow: false, label: 'button "Delete account"' });
    expect(refused.reason).toMatch(/use click on its \[number\]/);
    expect(await guard({ x: 20, y: 20, button: 'left' })).toMatchObject({ allow: false });
    expect(await guard({ x: 99, y: 99, button: 'left' })).toEqual({ allow: true });

    const approved = pressGuard(page, { approved: true });
    expect(await approved({ x: 10, y: 10, button: 'left' })).toMatchObject({ allow: true });
  });

  it('counts scrolls that end on time as success, but not unfinished clicks', () => {
    const base = { message: '', seconds: 1, presses: [] };
    expect(gestureSucceeded({ ...base, how: 'timed-out' })).toBe(true);
    expect(
      gestureSucceeded({
        ...base,
        how: 'timed-out',
        presses: [{ point: { x: 1, y: 1 }, button: 'left' }],
      }),
    ).toBe(false);
    expect(gestureSucceeded({ ...base, how: 'impossible' })).toBe(false);
  });
});

describe('newPageText', () => {
  it('lists text that appeared, ignoring shifted element numbers', () => {
    const before = 'heading 2 "Delivery"\n[3] button "Reset"\ntext "The parcel is waiting."';
    const after = 'heading 2 "Delivery"\n[4] button "Reset"\ntext "Delivered!"';
    expect(newPageText(before, after)).toEqual(['Delivered!']);
    expect(newPageText(before, before)).toEqual([]);
  });
});
