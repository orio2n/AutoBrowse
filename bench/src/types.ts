import type { AgentAccount, AgentSecret } from '@autobrowse/agent';
import type { BrowserDriver, PointerSurface } from '@autobrowse/browser';
import type { Page } from 'playwright-core';

/** Difficulty levels (ADR-007). */
export type Level = 'L1' | 'L2' | 'L3' | 'L4' | 'L5';

export interface GateRecord {
  kind: string;
  description: string;
}

export interface CheckContext {
  /** The Playwright page, for checks only: agents never see it. */
  page: Page;
  /** The agent's final answer, for question tasks. */
  result: string | undefined;
  gates: GateRecord[];
}

export type CheckResult = { ok: true } | { ok: false; reason: string };

export interface BenchTask {
  id: string;
  level: Level;
  /** The goal exactly as a user would type it. */
  goal: string;
  /** Path on the fixture server where the task starts. */
  start: string;
  check(context: CheckContext): Promise<CheckResult>;
  /**
   * Reference solution in the command language (`click <link "About us">`): proves the task is
   * solvable and that the check is right. `<role "name">` is resolved to a ref at run time.
   */
  solution: string[];
  /** Expected answer for question tasks, returned by the scripted agent. */
  answer?: string;
  /**
   * The task needs pixel-level mouse work (a mouse model such as Dexter-1): it only runs when the
   * bench has hands. Its reference solution is `pointerSolution` instead of `solution`.
   */
  needsHands?: boolean;
  /** Secrets the goal may name as `{{secret:name}}`. A run fails if a value reaches the model. */
  secrets?: AgentSecret[];
  /** Saved accounts the browser signs in with. A run fails if a password reaches the model. */
  accounts?: AgentAccount[];
  pointerSolution?: (pointer: PointerSurface, locate: Locate) => Promise<void>;
}

/** Viewport box of the element matching a CSS selector. For reference solutions only. */
export type Locate = (
  selector: string,
) => Promise<{ x: number; y: number; width: number; height: number }>;

export interface AgentContext {
  driver: BrowserDriver;
  task: BenchTask;
  signal: AbortSignal;
  maxSteps: number;
  /** For the scripted agent's pointer solutions; model agents must not use it. */
  locate: Locate;
}

export interface AgentRun {
  result?: string;
  steps: number;
  tokens: number;
  gates: GateRecord[];
  error?: string;
  /** What the agent did, one line per event, to understand a failure. */
  trace?: string[];
}

export interface BenchAgent {
  name: string;
  model?: string;
  run(context: AgentContext): Promise<AgentRun>;
}

export interface TaskResult {
  taskId: string;
  level: Level;
  agent: string;
  model?: string;
  success: boolean;
  reason?: string;
  steps: number;
  tokens: number;
  durationMs: number;
  gates: GateRecord[];
  trace?: string[];
}
