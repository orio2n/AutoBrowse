import {
  Demonstration,
  describeTask,
  isUrlAllowed,
  MAX_BLOCKS,
  maskSecrets,
} from '@autobrowse/agent';
import { normalizeUrl } from '@autobrowse/browser';
import type { RecordedAutomationView, RecorderView } from '../shared/ipc';
import type { AccountVault } from './accounts';
import type { AgentRunner } from './agent-runner';
import type { AutomationBrowser } from './automation-browser';
import type { SecretVault } from './secrets';
import { nodeId, type AutomationStore } from './store';

/** How long going back or forward may take to reach the page. */
const MOVE_MS = 5000;

interface Take {
  demonstration: Demonstration;
  /** Let runs use the browser again. */
  release: () => void;
  /** It is being stopped: the button and the closing window may both ask for it. */
  ending?: boolean;
}

/**
 * Records a task the user does by hand in the embedded browser, and saves it as an automation
 * (ADR-023). No run starts meanwhile: scheduled ones wait for the end of the recording.
 */
export class Recorder {
  private take: Take | null = null;
  private readonly listeners = new Set<(state: RecorderView) => void>();

  constructor(
    private readonly browser: AutomationBrowser,
    private readonly agent: AgentRunner,
    private readonly automations: AutomationStore,
    private readonly secrets: SecretVault,
    private readonly accounts: AccountVault,
  ) {}

  get recording(): boolean {
    return this.take !== null;
  }

  state(): RecorderView {
    const { take } = this;
    return {
      recording: take !== null,
      blocks: take?.demonstration.blocks.map(({ task }) => describeTask(task)) ?? [],
      notes: take?.demonstration.notes() ?? [],
      full: (take?.demonstration.blocks.length ?? 0) >= MAX_BLOCKS,
    };
  }

  onChange(listener: (state: RecorderView) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Start on the page that is open. */
  async start(): Promise<void> {
    if (this.take) return;
    const release = this.agent.hold();
    const known = [...this.secrets.reveal(), ...this.accounts.forRun().secrets];
    const demonstration = new Demonstration({
      mask: (text) => maskSecrets(text, known),
      secretFor: (page) => this.secretFor(page),
    });
    const take: Take = { demonstration, release };
    this.take = take;
    demonstration.open(this.browser.contents.getURL());
    try {
      await this.browser.recorder.start((action) => {
        demonstration.add(action);
        this.changed();
      });
    } catch (error) {
      this.take = null;
      release();
      this.changed();
      throw error;
    }
    this.changed();
  }

  /** Stop, and save what was done. Null when there is nothing to save. */
  async finish(): Promise<RecordedAutomationView | null> {
    const { take } = this;
    if (!take || take.ending) return null;
    // What is being typed is told now.
    await this.end(take);
    const { blocks } = take.demonstration;
    const first = blocks[0]?.task;
    if (!first) return null;
    const site = first.kind === 'open' ? hostOf(first.url) : '';
    const automation = this.automations.save({
      name: site ? `Recorded on ${site}` : 'Recorded automation',
      workflow: {
        trigger: { kind: 'manual' },
        nodes: blocks.map(({ task, targets }) => ({
          ...task,
          id: nodeId(),
          onFailure: 'stop',
          ...(Object.keys(targets).length > 0 ? { targets } : {}),
        })),
      },
      enabled: true,
      catchUp: true,
    });
    return { automation, notes: take.demonstration.notes() };
  }

  /** Stop, and keep nothing. */
  async cancel(): Promise<void> {
    if (this.take && !this.take.ending) await this.end(this.take);
  }

  /** The user typed an address. */
  opened(url: string): void {
    if (!this.take) return;
    this.take.demonstration.open(normalizeUrl(url));
    this.changed();
  }

  /** The user goes back or forward. No block does that: the page it leads to is opened instead. */
  moved(): void {
    const { take } = this;
    if (!take) return;
    const { contents } = this.browser;
    const arrived = () => {
      stop();
      if (this.take !== take) return;
      take.demonstration.open(contents.getURL());
      this.changed();
    };
    const stop = () => {
      clearTimeout(timer);
      contents.off('did-navigate', arrived);
      contents.off('did-navigate-in-page', arrived);
    };
    const timer = setTimeout(stop, MOVE_MS);
    contents.on('did-navigate', arrived);
    contents.on('did-navigate-in-page', arrived);
  }

  private async end(take: Take): Promise<void> {
    take.ending = true;
    try {
      await this.browser.recorder.stop();
    } finally {
      if (this.take === take) {
        this.take = null;
        take.release();
        this.changed();
      }
    }
  }

  /** The stored secret of a site, when it has only one. */
  private secretFor(page: string): string | undefined {
    const own = this.secrets.list().filter(({ site }) => site && isUrlAllowed(page, [site]));
    return own.length === 1 ? own[0]!.name : undefined;
  }

  private changed(): void {
    const state = this.state();
    for (const listener of this.listeners) listener(state);
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
