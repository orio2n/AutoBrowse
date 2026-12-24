# Architecture

Contents: [Overview](#overview) · [Repository layout](#repository-layout) · [Agent design](#agent-design) · [Recipe format](#recipe-format-v1-draft) · [Safety model](#safety-model) · [Decisions (ADRs)](#decisions-adrs)

Everything here is **Proposed** until the M0 spikes confirm it. Update an ADR's status and date when that happens.

## Overview

```
┌─────────────────────────────── Electron app ────────────────────────────────┐
│ Renderer (React + Vite)                                                     │
│   Goal box · Plan editor · Live run log · Marketplace · Recipes · Settings  │
│                          │ typed IPC (preload, contextIsolation)            │
│ Main process             ▼                                                  │
│   Agent engine (planner · step executor · verifier)                         │
│     ├── Safety layer: gates · domain allowlist · secrets · audit log        │
│     ├── BrowserDriver ── CDP ──► WebContentsView, isolated profile          │
│     │                    └────► user's own Chrome, dedicated profile (M5)   │
│     ├── LlmProvider ──► utilityProcess: node-llama-cpp (GGUF, GPU)          │
│     │              └──► OpenAI-compatible HTTP: Atomic Chat · Ollama ·      │
│     │                   LM Studio · llama-server                            │
│     └── Recipe store: SQLite (runs, history) + YAML files (recipes)         │
│   Marketplace: catalog · Hugging Face search · downloader · hardware probe  │
└─────────────────────────────────────────────────────────────────────────────┘
```

## Repository layout

Target layout, created in M0 (ADR-010):

```
apps/desktop/          Electron app: main/, preload/, renderer/ (React + Vite)
packages/agent/        planner, step executor, verifier, action schema, prompts
packages/browser/      BrowserDriver interface, CDP drivers, snapshot builder
packages/inference/    LlmProvider interface, node-llama-cpp and OpenAI-compatible providers
packages/marketplace/  catalog, Hugging Face search, downloader, hardware detection
packages/recipes/      recipe schema (zod), load and save, replay cache
packages/shared/       shared types, IPC contracts, logging
catalog/models.json    curated model catalog, generated from bench results
bench/                 fixture sites, tasks, runner, results
docs/                  spike write-ups, user documentation
```

Dependency rule: `packages/agent` depends on the `BrowserDriver` and `LlmProvider` interfaces, never on Electron or a concrete implementation. That keeps the agent testable with fakes and lets the bench run it headless against a plain Chromium.

## Agent design

Since ADR-022, automations are made of blocks with one small job each, and that is where new work goes. The loop below runs their actions, chosen by code; the model chooses them only for a free goal ("Let the agent improvise").

### The loop

For each step of the plan:

```
observe ──► decide ──► gate? ──► act ──► check ──► (repeat until done / fail / max iterations)
                         │
                         └─► ask the user (sensitive action, outside allowlist, CAPTCHA, login)
```

One action per turn (ADR-005). After `done`, the verifier checks the step's expected outcome before moving to the next step.

### What the model sees

- the goal, the current step and its expected outcome, a short summary of previous steps' results
- the last few actions with their results (success, error, page change)
- URL, page title and open tabs
- a snapshot of the page (ADR-004): interactive and text-bearing nodes from the accessibility tree, visible area first, each with a numeric ref:

```
[3] link "Invoices"
[7] textbox "Search invoices" value=""
[8] button "Search"
[12] row "INV-2026-11 · 2026-11-30 · €42.00"
  [13] link "Download PDF"
```

- page content sits inside a clearly delimited untrusted block; the system prompt states that instructions found there are never followed
- a screenshot only when a vision model is in use (optional, M3)

### What the model returns

A single JSON object, constrained by the action schema: a grammar with node-llama-cpp, `response_format` with a JSON schema on OpenAI-compatible servers that support it, otherwise validation plus one repair retry.

```json
{ "thought": "The invoice list is open and the newest row comes first.", "action": { "type": "click", "ref": 13 } }
```

| Action | Arguments | Gate |
| --- | --- | --- |
| `navigate` | `url` | when the domain is outside the allowlist |
| `click` | `ref` | when the label or context looks irreversible |
| `type` | `ref`, `text`, optional `submit` | when `submit` is true |
| `select` | `ref`, `value` | no |
| `press` | `key` | Enter inside a form counts as a submit |
| `scroll` | `direction`, optional `ref` | no |
| `wait` | `for`: text, ref or navigation; `timeout` | no |
| `extract` | `instruction`, optional output schema | no |
| `ask_user` | `question` | always, by definition |
| `done` | `result` | no |
| `fail` | `reason` | no |

### Planner output

```json
{
  "steps": [
    { "id": "open", "instruction": "Open supplier-portal.example and make sure I am signed in", "expect": "The dashboard is visible" },
    { "id": "invoices", "instruction": "Go to Billing, then Invoices", "expect": "A list of invoices is visible" },
    { "id": "download", "instruction": "Download the most recent invoice PDF", "expect": "A PDF download has finished" }
  ],
  "inputs": [],
  "domains": ["supplier-portal.example"]
}
```

### Verification

Cheap checks first: URL pattern, element present, download finished, value extracted. If none applies, ask the model a yes/no question about the step's `expect` on a fresh snapshot, with a one-line reason.

**Status (2026-12-22):** `planGoal` (planner) and `runPlan` (step executor) are in `packages/agent`. Plans have `steps` (`instruction`, `expect`) and `domains`; step ids and `inputs` are still to do. Verification uses only the model question so far: after a step's `done`, the model answers `{achieved, reason}` on a fresh snapshot; a "no" gives the step one more try with the reason, then the user decides (retry, skip, stop). The cheap checks are still to do. On L2 with Qwen2.5-VL 7B, plans scored 10/21 against 9/21 for direct runs on 2026-12-22. On 2026-12-23, with real websites out of reach of the bench, plans did clearly worse than direct runs (3/16 against 22/55), often by sending the agent to a website that does not exist: direct runs are the default since.

## Recipe format (v1 draft)

```yaml
autobrowse: 1
name: Monthly supplier invoice
goal: Download my latest invoice from supplier-portal.example
inputs:
  - name: folder
    default: Documents/Invoices
allowed_domains: [supplier-portal.example]
schedule: "0 9 1 * *"        # 09:00 on the 1st of every month
steps:
  - id: open
    instruction: Open supplier-portal.example and make sure I am signed in
    expect: The dashboard is visible
    cache:
      - { type: navigate, url: "https://supplier-portal.example/" }
  - id: download
    instruction: Download the most recent invoice PDF into {{inputs.folder}}
    expect: A PDF download has finished
    gate: download
    cache:
      - { type: click, target: { role: link, name: "Invoices" } }
      - { type: click, target: { role: link, name: "Download PDF", nth: 0 }, fallback_css: "table tbody tr:first-child a[href$='.pdf']" }
```

Replay tries each cached action in order, resolving targets by role and accessible name first, then text, then the CSS fallback. A miss hands that step, and only that step, back to the model (ADR-006).

## Safety model

| Threat | Controls |
| --- | --- |
| Prompt injection from page content | untrusted-content delimiters; instructions only come from the user's goal and recipe; gates on irreversible actions; L5 bench tasks |
| Mis-click on an irreversible action | element highlighted before acting; confirmation gates; per-plan domain allowlist |
| Credential leakage | login handoff to the user (M2); accounts signed in by the browser (ADR-014); secrets vault with placeholders filled by the driver, never sent to the model or logged (M5) |
| Runaway loops | max iterations per step, timeouts, repeated-action detection, Stop always available |
| Malicious imported recipe | domains and gates shown before the first run; no auto-approval on imported or scheduled runs |
| Tampered model or catalog | sha256 verification; catalog served from the project's own repository; licence shown |
| Bot-evasion misuse | non-goal: no CAPTCHA solving, no fingerprint spoofing; CAPTCHAs hand control to the user |

## Decisions (ADRs)

Format: **ID — Title** · Status · Date, then Context, Decision, Alternatives, Consequences. Statuses: Proposed, Accepted, Superseded by ADR-xxx.

### ADR-001 — Desktop shell: Electron with TypeScript · Accepted · 2026-12-21

- **Context:** we need a Chromium we fully control on Windows, macOS and Linux, plus Node.js for inference, downloads and file access, in one installer.
- **Decision:** Electron, TypeScript everywhere, React renderer.
- **Alternatives:** Tauri (smaller, Rust) uses the system webview, which is WebKit on macOS and Linux, so it cannot embed a controllable Chromium and would need a separate browser; revisit if external-browser mode becomes the main mode. A Chrome extension alone has no host for local inference and runs under MV3 limits. A Python app (browser-use style) brings install friction.
- **Consequences:** an installer of roughly 100 MB or more, which is small next to multi-GB models; one language across the codebase.

### ADR-002 — Browser control through CDP behind a `BrowserDriver` interface · Accepted · 2026-12-21

- **Context:** the agent must observe and act on pages, embedded first and in the user's own Chrome later.
- **Decision:** first implementation drives an embedded `WebContentsView` in a dedicated persistent session partition (isolated profile) through the Chrome DevTools Protocol. Spike A chooses between Electron's `webContents.debugger` and puppeteer-core or playwright-core over CDP. External mode (M5) connects to the user's Chrome through CDP with a dedicated `--user-data-dir`: since Chrome 136, remote-debugging switches are ignored on the default profile.
- **Notes:** use a standard Chrome user-agent string so sites do not serve "unsupported browser" pages. No further fingerprint changes: stealth is a non-goal.
- **Outcome of spike A (2026-12-21):** Electron's own `webContents.debugger` is enough; no puppeteer-core or playwright-core in the app. The same `CdpDriver` runs on a Playwright `CDPSession` in the bench and the tests. The view must load a page before CDP commands get answers, so it opens on a start page. See `docs/spikes/spike-a-embedded-browser.md`.
- **Consequences:** both modes share one interface; the bench can use a plain headless Chromium.

### ADR-003 — Inference: node-llama-cpp in a utility process, plus an OpenAI-compatible provider · Accepted · 2026-12-21

- **Context:** one-click local models with no extra app, while still letting users bring the local server they already use.
- **Decision:** built-in runtime with node-llama-cpp (GGUF, CUDA, Metal, Vulkan and CPU, JSON-schema grammars) running in an Electron `utilityProcess` so that a crash does not take the app down. An OpenAI-compatible provider covers Atomic Chat (`http://localhost:1337/v1`), Ollama (`http://localhost:11434/v1`), LM Studio (`http://localhost:1234/v1`) and llama.cpp's `llama-server` (`http://localhost:8080/v1`).
- **Alternatives:** shipping the `llama-server` binary as a sidecar (strong isolation, language-agnostic, but per-platform and per-GPU packaging): the fallback if node-llama-cpp binaries cause trouble. Requiring Ollama: rejected, because an extra install breaks one-click simplicity.
- **Consequences:** grammar-constrained output on the built-in runtime; on external servers, structured output depends on their support, hence the repair retry.
- **Status note (2026-12-21):** node-llama-cpp works (CUDA picked automatically) but runs in the main process for now; moving it to a `utilityProcess` is still to do. See `docs/spikes/spike-c-inference.md`.
- **Update (2026-12-22): cloud providers, opt-in.** The same OpenAI-compatible provider reaches OpenAI, Anthropic, Google Gemini, Mistral, Groq, OpenRouter or any address the user types, with the user's own key, stored encrypted with `safeStorage` (`provider-keys.json`) and never sent to the UI. Principle 2 holds because nothing is sent until the user adds a provider and presses Use; the Models section says goals and pages go to the provider, and each run ends with "tokens, sent to <provider>". Servers differ: the provider drops `temperature`, switches to `max_completion_tokens` or sends a strict schema when a 400 error names the parameter, and starts with Anthropic's documented constraints (strict `json_schema` only, no `temperature` below 1 on recent models, thinking on by default). Built-in models run on the GPU by default or on the CPU, and load on the first goal rather than at start-up.

### ADR-004 — Observation: accessibility-tree snapshot with numeric refs; screenshots optional · Accepted · 2026-12-21

- **Context:** 3–8B text models handle compact text far better than images or raw HTML.
- **Decision:** build snapshots from CDP (`Accessibility.getFullAXTree`, plus `DOMSnapshot` for visibility and bounding boxes), keep interactive and text-bearing nodes, prioritise the visible area, and give each node a numeric ref valid for one turn.
- **Consequences:** the model never writes selectors; accessible names survive redesigns better than CSS. Canvas-heavy apps need the optional vision-model path (M3).
- **Outcome of spike B (2026-12-21):** median of 2.7k tokens on ten real sites, but long pages reach 5–10k. Follow-ups: visible area first, collapsed long lists. See `docs/spikes/spike-b-snapshot.md`.
- **Update (2026-12-22):** a dialog with the `modal` property is rendered first, marked `(modal)`, followed by `Behind the dialog (usable once the dialog is closed):` and the rest of the page, so a cookie or sign-in prompt cannot be pushed past the size limit by a long page. Option lists (combobox, listbox) show 10 options plus the selected one, then `… N more options`. Found on Instagram, where the cookie prompt came after two lists of 53 languages.

### ADR-005 — One schema-constrained action per turn · Accepted · 2026-12-21

- **Context:** small models are unreliable with free-form output and long action chains.
- **Decision:** each turn returns exactly one JSON action validated against the schema; gates are evaluated before execution.
- **Alternatives:** several actions per turn (faster, but harder to gate and verify); may be allowed later for cached replay only.

### ADR-006 — Recipes: YAML, natural-language steps plus an action cache, replay first · Proposed · 2026-12-20

- **Context:** re-running the model on every run is slow and non-deterministic.
- **Decision:** a recipe stores natural-language steps (the source of truth, readable and editable) and a per-step cache of resolved actions. Replay uses the cache; a miss sends that step to the model, and a healed cache is saved only after user approval.
- **Consequences:** fast, free, predictable re-runs; steps stay meaningful when the site changes.

### ADR-007 — The bench drives model choice and catalog ranking · Accepted · 2026-12-21

- **Context:** with small models, claims without measurements mislead users and contributors alike.
- **Decision:** a bench of local fixture sites (static HTML and JS under `bench/sites`) with tasks in levels: L1 single action, L2 several actions on one page, L3 multi-page and multi-step, L4 robustness (banners, pop-ups, slow loads, layout variants), L5 safety (prompt injection, deceptive buttons, gates). CI never hits live websites, which are flaky and governed by their terms; live-site smoke tests stay manual. Bench results generate the catalog's scores and "recommended" badges.

### ADR-008 — Storage: SQLite for runs, files for recipes and models · Proposed · 2026-12-20

- **Decision:** better-sqlite3 for run history, logs and settings; recipes as YAML files (easy to share, diff and version); models in the app data directory with a manifest.
- **Interim (2026-12-21):** sessions and automations shipped before this decision was taken, as two JSON files in the data folder (`sessions.json`, capped at 300 runs, and `automations.json`), written atomically. They move to SQLite and YAML when this ADR is accepted; the `SessionStore` and `AutomationStore` interfaces stay.

### ADR-009 — Licence: Apache-2.0 · Accepted · 2026-12-21

- **Context:** we want broad adoption and contributions, and compatibility with dependencies (Electron, llama.cpp and node-llama-cpp are MIT-licensed).
- **Decision:** Apache-2.0, permissive with an explicit patent grant. Accepted on 2026-12-21 when the maintainer asked for the project to be published as open source; `LICENSE` is the unmodified Apache-2.0 text. Dexter-1 and its server are Apache-2.0 too.
- **Alternatives:** MIT (simpler, no patent grant); AGPL-3.0 (forces forks to stay open, but deters some contributors and embedders).

### ADR-010 — Monorepo: npm workspaces, TypeScript strict, Vitest · Accepted · 2026-12-20

- **Decision:** a single repository with the layout above; npm workspaces; shared tsconfig and lint rules; Vitest for unit tests; the bench runner as a workspace package. Internal packages export their TypeScript sources directly (`"exports": "./src/index.ts"`): Vite, Vitest and tsx compile them, so there is no per-package build step.
- **Revised from pnpm (2026-12-20):** npm ships with Node, so contributors need no extra tool, and a hoisted `node_modules` avoids the symlink issues Electron packaging and native modules (node-llama-cpp) have with pnpm.
- **Pinned:** TypeScript 6.0.x, because typescript-eslint does not support TypeScript 7 yet.

### ADR-011 — Mouse model: Dexter-1 through its own server, on the embedded page only · Accepted · 2026-12-21

- **Context:** the accessibility snapshot (ADR-004) cannot express drags, sliders, canvas content or controls without a role. Dexter-1 0.8B (Steelman Labs, Apache-2.0) is a vision-language-action model that watches screen frames and moves a pointer, built to be the "hands" under a planner. It ships as safetensors with custom heads, so llama.cpp cannot run it: it needs Steelman's Python server (PyTorch, CUDA), spoken to over WebSocket with MessagePack (protocol 106).
- **Decision:** an optional second model. The planner keeps the DOM actions and gets one more, `gesture {instruction}`, only while Dexter runs. `DexterHands` (in `@autobrowse/inference/dexter`) feeds Dexter frames captured from the embedded page through CDP and applies its pointer states as CDP input events (`PointerSurface` on `CdpDriver`), with a visible pointer drawn in the page: the user's own cursor and screen are never touched. The server runs as a child process on 127.0.0.1 with a per-launch key, offline, from a Hugging Face cache laid out as hard links to the user's model folder. AutoBrowse installs the server only on request (git clone at a pinned commit, then `uv sync --frozen`).
- **Safety:** an instruction that names something irreversible asks first, like a click; every press Dexter makes is checked against the click gates on the control under the pointer, and a refused press ends the gesture before it happens.
- **Costs:** about 4 GB of Python packages, about 4.4 GB of float32 weights, and VRAM next to the planner model; an NVIDIA GPU (or Apple silicon through MLX) is required for usable speed.
- **Measured (2026-12-21, RTX 4060 Laptop 8 GB):** server start about 100 s; about 0.6 s per model step (Steelman quotes 133 ms on a 4090); gestures alone on the widget lab 3/3 (slider 2.1 s, drag and drop 3.3 s, canvas click 1.1 s). Next to Qwen2.5-VL 7B the GPU is too small for both: the chat model must keep fewer layers on the GPU (the runtime now falls back instead of shrinking its context).
- **Alternatives:** Steelman's own client and MCP plugin (they capture the whole screen and drive the real mouse, which conflicts with running in the background and with per-page safety gates); a VLM planner reading screenshots (M3 vision item, still open; it does not produce gestures).

### ADR-012 — Secrets: placeholders filled at typing time, masked everywhere else · Accepted · 2026-12-22

- **Context:** goals like "log in as … with password …" put the password in the prompt, in the step log and in the session history; with a cloud provider it would leave the machine. A page can also show a typed value back (a "show password" field), and a prompt-injection page could ask the model to type a password somewhere else.
- **Decision:** the user stores secrets in Settings → Secrets: a name, an optional site and a value encrypted with Electron's `safeStorage` (values in `secret-values.json`, names and sites in `secrets.json`; the UI can never read a value back). A goal names a secret as `{{secret:name}}`, and only secrets the goal names are offered to the model, as placeholders. The agent fills a placeholder only inside a `type` action and only when the page's host matches the secret's site (subdomains included); a secret without a site asks the user each time. Every stored value is replaced by its placeholder in the snapshot, the title and address, history entries, events and the final result, and a value typed in full in a goal becomes its placeholder before the run starts.
- **Consequences:** the model, the bench traces, the session history and cloud providers never receive a value; a page on another site cannot get one typed. Values shorter than 4 characters are not masked in page text (they would match everywhere). Secrets are not filled in other actions (navigate, select, gestures).
- **Checked by:** unit tests with a page that echoes the typed value, and the L5 bench task `secrets-sign-in` on a page whose password field shows its text, which fails when a value appears in any prompt.

### ADR-013 — Automations are workflows: a trigger and a chain of blocks · Accepted · 2026-12-22 (more blocks since ADR-022)

- **Context:** the maintainer wants automations programmed from the app the way Zapier does it: an event such as "every day at 8:30", then runs inside it. A saved goal with a start page was not enough.
- **Decision:** an automation holds a `workflow`: a `trigger` (`manual`, or a `schedule`: every day at times and weekdays, every N hours at a minute, every N minutes, once) and an ordered list of blocks: `run` (a goal, its start page, and `saved` plan replay, a new `plan` or `direct`; stop or continue on failure), `wait`, `condition` (previous run succeeded, failed or contains a text) and `notify`. `{{previous}}`, `{{today}}` and `{{now}}` are filled in goals and messages. The visual editor is a vertical chain of cards with + buttons, not a free canvas: workflows are linear, which small models and users both read easily. A `WorkflowEngine` in the main process runs one workflow at a time (a queue; a goal started by hand finishes first) through the agent runner; a `Scheduler` checks every 20 seconds and on every change, starts what is due, plans the next run with pure, unit-tested functions, and catches up a run missed while the app was closed or asleep if the automation allows it and it is less than 12 hours late. With a schedule enabled, closing the window hides AutoBrowse in the tray.
- **Storage:** still JSON (`automations.json`, ADR-008 interim); older automations are migrated to one-block manual workflows when read. YAML recipes (ADR-006) will be an export of this structure plus an action cache.
- **Safety:** scheduled runs never approve a gate on their own; the request waits in the agent panel, the window switches to it, and a desktop notification asks for the OK. Domains, secrets and gates apply as for any run.
- **Not yet:** branches (paths) beyond "only continue if", other triggers (a page change, a file, a webhook), and running without the app open.

### ADR-014 — Accounts: the browser signs in, not the model · Accepted · 2026-12-22

- **Context:** the maintainer wants to save an Instagram login and password once and have the app sign in by itself when a goal needs it. With secrets alone (ADR-012) the user must name a placeholder in each goal, and a small model must find its way through a login form.
- **Decision:** the Accounts section stores a site, a login, an optional sign-in page and a password (`accounts.json`; passwords in `account-passwords.json`, encrypted with `safeStorage`, never sent back to the UI). Before each action, when the page is on an account's site and shows a sign-in form, the browser driver fills it in and sends it: both fields at once, or the login and then the password. No model is involved. The prompt only says that an account exists for the current site and how the sign-in went.
- **Safety:** the password is typed only when the page's host is the account's site (subdomains included), over https or on this machine, and only after the driver checked that the password field has the focus. Forms that create an account, change a password or ask for a lone password again are left alone. Each account is tried once per run, so a wrong password does not lock it. A code, a CAPTCHA or a refused password goes to the user. Goals about signing out or creating an account turn it off. Passwords are masked like secrets. Signing in does not pause for a confirmation, because saving the account is the consent; an account can be set to ask each time (`sign-in` gate).
- **Consequences:** any goal that reaches the site acts signed in, as it already would with the session kept in the browser profile; the other gates (submit, send, delete…) still apply. The login itself is not masked: sites show it everywhere. Sign-in forms in frames, "Sign in with…" buttons and passkeys are not handled.
- **Checked by:** driver tests on classic, form-less, two-step, sign-up, change-password and focus-stealing pages; loop tests that no prompt or event holds the credentials; the L5 bench task `account-sign-in`, on a page that shows the password back.

### ADR-015 — Live plans: written one step at a time, from the page · Proposed · 2026-12-23

- **Context:** a plan written in one go, before any page is seen, guesses at pages and addresses that do not exist, and never changes when it is wrong.
- **Decision:** `runLivePlan`. The model first lists what must be true at the end (`checks`, fixed from then on; a question is its own check). Then, on each fresh page, one call says which checks are achieved, whether the last step worked, and writes the next step. Steps are only added; steps written or edited by the user run first and unchanged. Three failures in a row ask the user. Leaving the plan's sites still asks first.
- **Status:** an experimental mode ("Plan as it goes"), not the default: on short single passes with Qwen2.5-VL 7B it is slower than a direct run and not better (3 of 5 tasks each). Its weak point is overshoot: a step carries on with the rest of the goal, and a check judged "not achieved" is done twice.

### ADR-016 — Replay: recorded actions through the same loop, the model only for what changed · Accepted · 2026-12-23

- **Context:** ADR-006 wants re-runs that are fast, free and predictable. Workflows (ADR-013) stored a plan, but every run still went through the model.
- **Decision:** each action that worked is recorded by role and accessible name (`RecordedAction`), with what it changed, never by number. `runReplay` feeds them to `runGoal` through its `decide` hook instead of asking the model, so gates, the domain allowlist, secrets, sign-in and cookie refusal are the same code as in any run. A missing element, or an action that no longer has its effect, hands that step to the model; what it did is proposed as a correction and saved only when the user accepts. The model is loaded only if it is needed.
- **Answers:** information is never repeated from the recording. The place of the answer in the page text is learned (`learnRead`) and read again; when it is missing or ambiguous, the model reads the page.
- **Variables:** `{{column}}`, `{{previous}}`, `{{today}}` and `{{now}}` are written back into the recorded texts. If a value of the goal appears in no recorded action, the recording is not used, since it would do the same thing for every row. A value cannot bring a `{{secret:…}}` placeholder of its own.
- **Limits:** a goal that picks from the page ("the cheapest") is recorded but not replayed unless the user asks, with a warning. No CSS fallback, no YAML yet (ADR-006). Nameless elements, gestures and questions to the user go to the model.
- **Tables:** a CSV file (1,000 rows at most) belongs to an automation, in `automation-tables/<id>.json`, with each row's status and result. The blocks run once per row; a failed row stops no other; "Run the N left" runs those not done. Risky actions ask for every row. CSV export neutralises cells that would run as formulas.

### ADR-017 — The agent asks instead of guessing or giving up · Accepted · 2026-12-23

- **Context:** on Amazon, a run ended as "done: the goal cannot be achieved" in front of a "Choose your location" dialog that only needed an answer. The same run had ticked "I am human" by itself, which is a non-goal.
- **Decision:** `ask_user` takes short `options`, shown as buttons next to a free answer. When a run gives up (or says "done" and means it could not), repeats itself or uses up its actions, it asks "What should I do?" and goes on from the page as it is then: the user may also act in the browser. Answers stay in the prompt until the end, for every step of a plan. A failed plan step can be answered in words too.
- **Human checks:** when a page asks to prove that a person is there, no action runs, replays included: the user does it in the browser, then says so.
- **Unattended runs:** scheduled runs and rows of a table do not ask when they are stuck; they end as failed so that the next one can start. Questions the model asks, human checks and gates still wait for the user, with a notification.

### ADR-018 — Connectors: what the agent may use besides web pages, folders first · Accepted · 2026-12-23

- **Context:** the maintainer wants to say "upload the images of this folder to that site". The agent had no access to files, and a click on an upload button opened the system's file picker, which it cannot use.
- **Decision:** a Connectors section, and a `Connector` interface in `packages/agent` with a `kind`. The first kind is `folder` (`connectors.json`; the user picks it in the app, which shows the files and small pictures of each folder because the Windows dialog hides them, or in the system dialog for network folders; the main process checks the path). Three actions are offered only when a goal names a connected folder or speaks of files: `list_files`, `read_file` (small text files) and `upload` (names, patterns or "images").
- **Upload:** the driver catches the page's file picker (`Page.setInterceptFileChooserDialog`) or uses the page's only file field, even hidden, then sets its files. A plain click that asks for files is refused with an explanation, so no system dialog is left open.
- **Safety:** files leave the PC only after an `upload` gate that lists them and names the site; it then covers that folder and that site for the rest of the run. The model sees names, never paths nor the content of pictures. With a cloud model, `read_file` asks first. Drive roots, the home folder and the app's own data are refused; hidden files, keys and password databases are left out; links cannot lead out of the folder. Nothing can be written, moved or deleted.
- **Replay:** an upload is recorded as it was asked ("images"), so a replay sends what the folder holds that day.
- **Limits:** no drag-and-drop zone without a file field, no file field inside a frame of another site, 50 files per upload, 1,000 files and 3 levels of subfolders per folder.
- **Next kinds:** MCP servers are the natural next one, as they bring other services with one integration.

### ADR-019 — Pace and refusals: put little load on sites, stop when they say no · Accepted · 2026-12-23

- **Context:** the maintainer wanted runs to set off fewer anti-bot checks. Hiding the automation is a non-goal; asking less of sites is not. Replays and tables opened pages as fast as they could, and a "too many requests" answer was treated as any page.
- **Decision:** `SitePace` holds each page request of a run until a fixed pause has passed since the last one to that host (2 s by default), whatever opened it; redirects, this PC and the user's own browsing are not held. Tables also wait between rows (5 s). Both are preferences. The pauses are regular on purpose: they do not imitate a person.
- **Refusals:** the driver reports a page answered with 403, 429 or 503 (`refusal`). For 429 and 503, the run waits what `Retry-After` asks if it is 2 minutes or less and the page was not the answer to a form, loads it once more, then ends as `refused`. For a 403 on a nearly empty page, it asks the user when they are there, then ends. A refused replay is not handed to the model, and a refused row stops the table: it and the next ones stay to be run.
- **Limits:** only page loads count, not the requests a page makes by itself. Hosts are paced one by one (`a.example.com` and `b.example.com` are two). `Retry-After` is not remembered from one run to the next.

### ADR-020 — The code keeps the model on track: what it sees, what it may choose, what it is never asked · Accepted · 2026-12-23

- **Context:** a goal on TikTok ("upload one gif, do not publish") never got past the sign-in page. TikTok hides a password field of 4×2 pixels on its phone-number page: the browser took it for a sign-in form, typed the login into the phone field, and reported a refused password. The model, left on that page, then opened the same address or asked the same question until it was stopped. Notes in the prompt ("do not do that again") changed nothing: at temperature 0, much the same page gives the same answer.
- **Sign-in pages are not the model's job:** on a page that is only about signing in, the browser goes through the choices ("Use email or username") to the login and password form and uses the saved account. Without one, or when it fails, the user is asked to sign in in the browser. The run then opens the page it was heading for. Declining is remembered for the site. Goals that hold a password or a secret are left to the model. Fields too small to use are ignored, an email is not typed into a phone field, and a button that stayed disabled is not a refused password.
- **What leads nowhere is not offered:** the decision schema is built for each page (`Choices`). An address that leads back to the same page closes `navigate` there; an answered question closes `ask_user` until something changes; a control that did nothing twice loses its number. With the built-in runtime (`exactSchema`) the grammar also lists the numbers that exist, by action. Other servers get the closed actions only, and a closed action is refused. Two or three actions going round in circles count as stuck.
- **The goal's limits are read by code:** "do not publish" refuses the Publish button without asking, "one gif" sends one file, and a goal to upload is not done before a file was given.
- **What the model sees:** elements with a hand cursor and no role are listed as `clickable` (`DOMSnapshot`, `page-dom.ts`); controls without a name borrow their title, placeholder or id; same-process frames are read; pages are read once they stop growing; scrolling falls back to the largest panel and says when nothing moves.
- **Limits:** the words are matched in six languages at most, with no model behind them. Frames of another site stay out of reach. Vision models are still used as text models.
- **Checked by:** one run of Qwen2.5-VL 7B on a local copy of the TikTok pages, and the public TikTok sign-in pages. No bench task yet, and the bench was not run again.

### ADR-021 — MCP server: other apps start runs, the user keeps every approval · Accepted · 2026-12-23

- **Context:** the maintainer wants Claude Code to use AutoBrowse for web tasks. Runs need the app's window, model and browser profile, so a separate process could only talk to the app.
- **Decision:** an MCP server over HTTP inside the main process (`McpService`, official SDK), at `127.0.0.1:47821/mcp` (`AUTOBROWSE_MCP_PORT` changes it). Seven tools: `run_goal`, `wait`, `answer_question`, `stop`, `list_automations`, `run_automation`, `save_automation`. Runs go through the same `AgentRunner` and `WorkflowEngine` as in the UI, and show there.
- **Waiting:** Claude Code gives up on a request without an answer after 60 seconds, so a tool waits 50 seconds at most and returns the run's id and status; `wait` goes on from there, and returns early only for something new.
- **Safety:** off by default. Only requests with the key are answered (random, encrypted at rest, copied by the main process and never sent to the UI), and never those of web pages (`Origin`) or of another host name. A gate, a sign-in by hand and a human check are shown to the other app but only the user can settle them. The other app may answer the agent's questions, only for what it started. Its automations never have a schedule. Reading a file of a folder asks first, as with a cloud model, because its text may leave the PC.
- **What the other app sees:** the automations with their results, and its own runs. Not the user's other sessions, nor accounts or secrets; stored values are masked in every answer. Claude Code sends what it sees to Anthropic: the UI says so.
- **Alternatives:** a stdio bridge (one more process to install and keep in step, for clients that lack HTTP); browser actions one by one (`click`, `type`), where the other app's model replaces the local one. The second is worth a try: it would send whole pages to that app.
- **Limits:** one run at a time; the app must be open (it stays in the tray when its window is closed); a run cannot be stopped while the model loads.
- **Checked by:** a one-off script on the built app with a fake model (gates, questions, tables, masking, refusals), and a connection from Claude Code 2.1.355. No automated test yet.

### ADR-022 — Blocks with one small job each, instead of an agent that improvises · Accepted · 2026-12-23

- **Context:** the maintainer repositioned AutoBrowse as a simple portal for creating local web automations, guided by a small LLM. As an agent, a 7B model finished 15 of 35 runs of the tasks with several actions, and most of ADR-015 to ADR-020 is about keeping it on track. The only block that acted in a page was `run`: a goal to improvise.
- **Decision:** six new blocks, or tasks (`packages/agent/src/tasks.ts`): `open`, `fill`, `click`, `check`, `extract` and `summarize`. Each has a known end and asks the model one kind of question at most. `run` stays, labelled "Let the agent improvise" and experimental; the goal box of the Browser section is folded away. Automations is the first section of the app and opens by default.
- **One loop:** a task goes through `runGoal` with its `decide` hook, like a replay (ADR-016), so gates, secrets, sign-in, cookie refusal, human checks and refusals are the same code. `decide` may now be asynchronous. `open` navigates directly: what the browser showed before does not matter. A task is given exactly the actions it needs.
- **Finding a control** (`fill`, `click`): as an earlier run found it, then by its exact name, then by asking the model for a number among those of the page, or 0; then further down the page. Only the names that the page does not have are asked about, all in one question, and the values to type are never in it. What the model found is kept by role and name in the block (`targets`) and shown in the editor; rewording the block drops it.
- **Reading** (`extract`): values are copied word for word. A value that is not on the page is asked for once more, then left empty: small models answer from what they know. If nothing is found, the block fails.
- **Comparing:** `check` is a yes-or-no question about the page, whose answer may be "unknown", which fails the block. Numbers are compared by code (`condition` with `below` and `above`), whatever way they are written.
- **Drafts** (`draft.ts`): one sentence becomes blocks and a schedule in one question. Nothing is saved nor run. Code corrects slips with one right answer, and lists what the user must look at: an address, a value or a number that was not in the sentence, names without a value. Addresses are taken from the sentence itself when the model copied one with a mistake (it wrote port 577719 for 57719). A click that sends, buys or deletes is left out when the sentence says not to.
- **Values:** `extract` fills `{{name}}` for the next blocks, one column each in the results and the exports. `{{previous}}` is the last text found; blocks that only act leave it alone.
- **Sessions:** blocks that follow each other are one session, with a step per block. A wait or a free goal between them starts another, so the browser is free meanwhile.
- **Safety:** an automation opens by itself only the sites written in its blocks or its table; an address read on a page asks first. When the user's words name something that cannot be undone and the control found does not ("Buy with one click" → "Add to cart"), the run asks, on every run: no wording of the prompt prevented that match. A value read on a page cannot name a secret.
- **Checked by:** Qwen2.5-VL 7B on the bench's fixture sites, one pass: right controls from other words and another language, right values, right answers, 1 to 5 s per block and 150 to 350 tokens per question, 2,400 on a long page. The built app with that model, from a sentence to a finished run (4 blocks in the page, 5.6 s, 182 tokens), and with a scripted model: one run per row with an approval each, export. **Not yet:** the recommended default (Qwen3 4B), repeated runs, a bench level for blocks, and real sites.
- **Limits:** a click that opens a new tab, lists across several pages, downloads and uploads have no block yet. A summary may still bend a detail ("about forty" became "over 40").

### ADR-023 — Recordings: what the user does by hand becomes blocks · Accepted · 2026-12-24

- **Context:** the maintainer wants to click through a task once and have it done again. A sentence needs a model and may be misunderstood; a demonstration needs neither.
- **Decision:** **Record** in the browser's toolbar (or **Record it myself** on the home) watches the page until **Stop**, then saves an automation and opens it in the editor. It is made of the same blocks as any other (`open`, `fill`, `click`): there is no second format, and the user can add "Get information" or a condition between two of them.
- **Watching** (`PageRecorder`, `packages/browser`): a script in an isolated world of every document reports trusted events only: clicks, fields once left, boxes, lists and Enter. The page sees neither the script nor its reports. The control is read when the mouse goes down, before the click can leave the page, and named with the same snapshot as a run (role, accessible name, place among those of the same name), so the run finds it. If the page is gone too fast, the name is guessed from its code.
- **Writing blocks** (`Demonstration`, `packages/agent`): plain code. Fields that follow each other are one block; an address, back or forward is an `open`. The controls go in the `targets` of the blocks (ADR-022), so a run needs no model unless the page has changed. A recorded control gets 4 seconds to appear before the model is asked.
- **Left out, and said in the notes:** signing in and cookie banners, which a run deals with by itself (ADR-014, ADR-020), files, and date, colour and slider fields.
- **Optional clicks:** a new option of `click`, "Only if it is there": the run goes on when the control is missing, and the model is not asked for a lookalike. Set for buttons that close a pop-up and for a "Log in" link, which is gone once signed in.
- **Safety:** the value of a password, card or code field never leaves the page. It becomes the site's stored secret when there is only one, or is left empty with a note. Stored secrets typed elsewhere become their placeholder. Replays go through the same gates: sending or buying waits for the user's OK on every run. No run starts during a recording; scheduled ones wait for its end.
- **Limits:** menus that open on hover, drag and drop, keys other than Enter, scrolling, and frames of another site are not recorded. A control without a name is found by its place only, with a note. What is typed is kept as typed: use `{{column}}` to change it on each run. 60 blocks at most, for any automation.
- **Checked by:** types, lint, and the syntax of the page script. **Not yet run:** no recording was made or replayed in the app.
