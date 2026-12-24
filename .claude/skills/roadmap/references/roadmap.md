# Roadmap

## Why this order

Risk first. The biggest unknown is whether small local models can drive a browser reliably. M0 to M2 answer that question, and M4 then makes automations cheap and durable.

**Revised 2026-12-21:** AutoBrowse must itself be the model host, like Atomic Chat or LM Studio, not a client of them. The built-in runtime and the core of the marketplace (M3) are therefore built together with the M1 agent loop, so the first natural-language test already runs on a model downloaded inside the app. External servers stay supported as an option.

**Revised 2026-12-23:** M0 to M2 answered the question: small models do not drive a browser reliably when they choose every step (L2: 43 %), and a first pass shows them right on nearly every precise question asked one at a time (to be confirmed by the bench for blocks). AutoBrowse is now a portal for creating automations made of blocks (`vision.md`, ADR-022). M4 becomes the heart of the product and comes first; the open items of M1 and M2 that only serve an improvising agent are parked.

Safety is not a late milestone: each milestone has a **Safety baseline** that applies to all of its items.

## Overview

| # | Milestone | Outcome | Status |
| --- | --- | --- | --- |
| M0 | Foundations and spikes | Monorepo, CI, and the three riskiest techniques proven | 🟡 |
| M1 | First agent loop | One instruction, and the agent acts in the embedded browser until done | ⏸ |
| M2 | Step-by-step plans | Goal → editable plan → executed and verified step by step | ⏸ |
| M3 | Local models and marketplace | One-click model download and a built-in runtime, no terminal | 🟡 |
| **M4** | **Automations** | **A sentence → blocks to check → run, save, schedule, one run per row** | 🟡 **now** |
| M5 | Trust and reach | Secrets vault, hardened safety, external Chrome, CLI and MCP | ⬜ |
| M6 | v1.0 release | Signed installers, auto-update, docs, translatable UI | ⬜ |

---

## M0 — Foundations and spikes 🟡

**Goal:** a skeleton everyone can build on, and evidence that the riskiest techniques work before we commit to them.

- [x] Repository: npm workspaces, TypeScript strict, ESLint and Prettier, Vitest, layout from `architecture.md` (ADR-010)
- [ ] CI on GitHub Actions: lint, typecheck and tests on Windows, macOS and Linux. 🟡 Workflow written (`.github/workflows/ci.yml`), not yet run on GitHub
- [x] Community files: LICENSE (Apache-2.0, ADR-009), CONTRIBUTING.md, CODE_OF_CONDUCT.md, SECURITY.md, issue and PR templates
- [x] 🔬 Spike A, embedded browser control: an Electron window with a `WebContentsView` in its own session partition; through CDP, navigate, click an element by ref, type text, read URL and title (ADR-001, ADR-002)
- [x] 🔬 Spike B, page snapshot: accessibility-tree snapshot with numbered refs for interactive elements; measure its size on 10 real sites; target a median of 3k tokens or less (ADR-004)
- [x] 🔬 Spike C, local inference: (a) OpenAI-compatible client against Atomic Chat, Ollama and LM Studio with JSON-schema output; (b) node-llama-cpp in an Electron `utilityProcess`, loading a GGUF on the GPU with grammar-constrained JSON (ADR-003, ADR-005). Built-in runtime runs on CUDA with grammar-constrained JSON; not yet tested against a running external server (`docs/spikes/spike-c-inference.md`)
- [x] Bench skeleton: fixture sites served on localhost, and a runner that records success, steps, time and tokens per model (ADR-007)

**Done when:** `npm run dev` opens the app with an embedded browser and a prompt box; each spike has a short write-up in `docs/spikes/`; ADR-001 to ADR-005 are Accepted or revised.

**Safety baseline:** the embedded browser uses its own isolated profile, never the user's everyday Chrome profile.

---

## M1 — First agent loop ⏸

> Parked 2026-12-23 (ADR-022): the loop runs the actions of the blocks. The L2 target for an improvising agent is no longer pursued.

**Goal:** prove the observe → decide → act loop with one natural-language instruction.

- [x] Action schema v1 (`navigate`, `click`, `type`, `select`, `press`, `scroll`, `wait`, `extract`, `ask_user`, `done`, `fail`) as zod schemas exported to JSON Schema
- [x] Executor loop with a maximum number of iterations, timeouts, and a retry when a ref has gone stale
- [x] Snapshot follow-ups from spike B: visible area first, long lists collapsed, so long pages stay near 3k tokens. Modal dialogs come first (they block the page behind them), option lists past 10 are cut short keeping the selected option, and a page too long for the limit keeps what is on screen, then what is just below and above, with markers saying how many lines are left out (2026-12-22)
- [x] Provider: OpenAI-compatible client with a configurable base URL and model, and presets for Atomic Chat, Ollama, LM Studio and llama-server
- [x] UI: instruction box, embedded browser, live action log (thought, action, result), Stop button
- [x] Highlight the target element before each action, so the user sees what is about to be clicked
- [x] Bench L1 (a single action) and L2 (several actions on one page): at least 15 tasks. 8 L1 and 7 L2 tasks on six fixture sites (2026-12-22); `--repeat N` samples at a small temperature so a success rate means something (at temperature 0 every run of a task is the same sample)

**Done when:** L1 ≥ 80 % and L2 ≥ 60 % with a 7–8B instruct model on reference hardware; any run stops within one second of pressing Stop.

**Measured (2026-12-22, Qwen2.5-VL 7B Q4, RTX 4060 Laptop, 3 runs per task at temperature 0.4):** L1 23/24 (96 %) ✅; L2 9/21 (43 %) running goals directly, 10/21 (48 %) with plans: below the 60 % target. The weakest tasks: adding two items to the cart (0/3), the to-do list (0–1/3), the long manual (1/3, the model often gives the admin console's port).

**Safety baseline:** page content is wrapped and labelled as untrusted in every prompt; the agent pauses for confirmation before form submits, downloads, and clicks whose label suggests buy, pay, send, delete or publish (heuristic v1); Stop is always reachable.

---

## M2 — Step-by-step plans ⏸

> Parked 2026-12-23 (ADR-022): blocks replace plans as what the user reads and edits. Variables landed with them, in M4. Run history in SQLite and the robustness bench (L4) still matter and move to M4.

**Goal:** the heart of the product: a goal becomes successive instructions that the user controls.

- [ ] Planner: goal → ordered natural-language steps, each with an expected outcome, plus the inputs and domains the plan needs. 🟡 Steps with an expected outcome and the domains landed (2026-12-22, `planGoal`); inputs still to do
- [ ] Plan editor: edit, reorder, insert and delete steps, before and during a run. 🟡 Before a run and after it (then run again, or from any step); editing during a run still to do
- [x] Step executor: runs the M1 loop scoped to one step, then verifies that step's expected outcome (2026-12-22, `runPlan`: the model checks the expected outcome on a fresh snapshot; a step that claims success too early gets one more try with the reason; cheap checks such as URL patterns still to do)
- [x] Run controls: pause, resume, retry step, skip step, run from step N (2026-12-22: pause holds the run before its next action; a failed step asks Retry, Skip or Stop; any step can be run again with the earlier results)
- [x] Variables: landed as the values of blocks (2026-12-23, ADR-022)
- [x] `ask_user`: the agent asks a question mid-run and continues with the answer
- [x] Login handoff: when a sign-in is needed, the agent pauses and the user signs in in the embedded browser; the session persists in the isolated profile (2026-12-23, ADR-020)
- [ ] Run history in SQLite: steps, actions, results and screenshots of every run (ADR-008). 🟡 The Sessions section keeps every run with its steps, result, model and tokens (search, run again, delete), stored in `sessions.json` for now; SQLite and screenshots still to do
- [ ] Bench L3 (multi-page, multi-step) and L4 (robustness: cookie banners, pop-ups, slow loads, layout variants). 🟡 L4 has two cookie-banner tasks (a French modal that blocks the page, an English bottom bar), whose checks also require the banner to be refused

**Done when:** L3 ≥ 50 % and L4 ≥ 50 %; a user can fix a failing step by rewording it and rerun from that step.

**Safety baseline:** each plan has a domain allowlist, inferred from the goal and shown to the user; navigating outside it asks first. ✅ (2026-12-22): domains from the goal and the planner, shown as editable chips on the plan. Cookie banners are answered with the most privacy-preserving choice unless the user says otherwise.

- [x] Cookie banners (landed early, 2026-12-22): before each step the browser presses the refuse button of a consent prompt (known platforms such as OneTrust, Didomi, Cookiebot, Usercentrics; otherwise refuse labels in six languages, inside a dialog or bar that talks about cookies), in the page, its shadow roots and same-site frames, and the step log says so. A click that accepts cookies asks first. A goal that asks to accept cookies turns this off. Not yet: banners in a frame from another site, and prompts whose only refusal is inside a settings panel (left to the model)

---

## M3 — Local models and marketplace 🟡

**Goal:** the Atomic Chat-style experience: no terminal and no other app needed.

- [x] Hardware detection: RAM, GPU, VRAM, backend (CUDA, Metal, Vulkan, CPU), free disk space
- [x] Curated catalog (`catalog/models.json`): models validated on the bench, with size, quantization, context length, licence, sha256, bench scores and minimum hardware
- [x] "Recommended for your PC": the best bench score that fits in memory with headroom for the context
- [x] Hugging Face search for any GGUF (marked "not validated"), with a quantization picker
- [x] Downloader: resumable, sha256-verified, disk-space checked, with progress and cancel
- [x] Model manager: installed models, disk usage, delete, set default
- [x] Device and loading (2026-12-22, asked by the maintainer): GPU (default) or CPU for built-in models; the chosen model is remembered but loads on the first goal or with "Load now", not at start-up; "Unload" frees its memory
- [x] Cloud providers and other servers, opt-in (2026-12-22, asked by the maintainer; ADR-003 update): OpenAI, Anthropic, Gemini, Mistral, Groq, OpenRouter or any OpenAI-compatible address, with the user's key encrypted by `safeStorage`; the UI says that goals and pages go to the provider, and each run says where its tokens went
- [ ] Built-in runtime: node-llama-cpp in a `utilityProcess`, automatic GPU backend selection, crash isolation and restart (ADR-003). 🟡 Runs in the main process with automatic GPU selection; isolation still to do
- [ ] Onboarding wizard: hardware check → recommended model → download → demo task on a bundled fixture page. 🟡 Automations shows a three-step guide with the recommended model one click away; the bundled demo page and its automation, ready to run, landed (2026-12-24: served on this PC at a fixed address, so the blocks and gates treat it as any site; not yet run with a real model). The wizard itself is still to do
- [ ] 🔬 Vision models (optional): VLM support (GGUF + mmproj) for screenshot reasoning on canvas-heavy pages
- [ ] Mouse model (optional): Dexter-1 0.8B as the agent's "hands" for gestures the accessibility tree cannot express (ADR-011). 🟡 Client, `gesture` action, press gates, server install and start, Models-tab section and three L3 bench tasks landed. Measured on an RTX 4060 Laptop: Dexter alone 3/3 gestures; Qwen2.5-VL 7B + Dexter 2/3 L3 tasks (the slider task runs out of time with Qwen partly on the CPU). In-app download of the Dexter model still to do

**Done when:** on fresh Windows, macOS and Linux machines, a non-developer goes from installer to a successful demo task with no terminal and no other app; catalog rankings come from bench results.

**Safety baseline:** catalog and model files are integrity-checked; a model's licence is shown before download.

---

## M4 — Automations 🟡 (current focus)

**Goal:** anyone can create an automation that works, and it keeps working, cheaply.

- [x] Blocks with one small job for the model: open a page, fill in fields, click, get information, check the page, summarize (2026-12-23, ADR-022)
- [x] From a sentence to blocks, with what to check pointed out; four examples to start from (2026-12-23)
- [x] Automations is the home of the app; free goals are folded away as experimental (2026-12-23)
- [x] Values passed between blocks, numbers compared by code, one column per value in exports (2026-12-23)
- [ ] Bench for blocks: each kind of block and drafts, several runs, on the recommended models; the catalog ranks models by it. **Next**, since the default model (Qwen3 4B) has not been tried with blocks yet
- [x] Record a task: do it once by hand in the browser, and it becomes blocks that run again without the model (2026-12-24, ADR-023; not yet tried on real sites, no test yet)
- [ ] Recordings: hover menus, date and slider fields, files, and "Get information" by pointing at it while recording
- [ ] Try a block alone from the editor, on the page that is open
- [ ] Pick a control by pointing at it in the page, instead of naming it
- [ ] Lists: every item of a list, over several pages, as rows
- [ ] Blocks to download a file to a folder and to upload one (the actions exist, ADR-018)
- [ ] Create automations made of blocks over MCP (ADR-021 saves goals only)
- [ ] Run history in SQLite, with screenshots (from M2, ADR-008)

- [ ] Recipe format v1 in YAML (draft in `architecture.md`): goal, inputs, steps, action cache, allowed domains, schedule (ADR-006)
- [ ] Save a successful run as a recipe; import and export `.autobrowse.yaml` files. 🟡 Automations are workflows (ADR-013): a trigger and a chain of blocks (run a goal, wait, condition, notify) built in a visual editor; a run saved from Sessions keeps its plan and replays it; runs still go through the model, and YAML import and export are still to do
- [x] Deterministic replay: recorded actions (role and accessible name) replayed with no model call (2026-12-23, ADR-016; text and CSS fallbacks still to do)
- [x] Self-healing: on a cache miss, fall back to the model for that step only, show the change, update the cache after user approval (2026-12-23)
- [x] Parameters: run a recipe with different inputs, including one run per row of a CSV file (2026-12-23: `{{column}}` in goals, start pages and messages; rows left or failed can be run again)
- [x] Scheduler: cron-like schedules while the app runs in the tray, a missed-run policy, desktop notifications (2026-12-22, ADR-013: every day at chosen times and weekdays, every N hours or minutes, once; catch-up of a missed run within 12 hours when allowed; tray icon with pause; notifications when a scheduled run ends or waits for an OK)
- [ ] Outputs: extracted data to CSV or JSON files, downloads to a chosen folder. 🟡 Results of rows and of past runs export to CSV and JSON (2026-12-23); downloads to a folder still to do

**Done when:** the blocks and drafts metrics of `vision.md` hold with the default model; replaying a recipe on an unchanged fixture makes 0 model calls and succeeds every time; on a modified fixture it heals the broken step and asks for approval; a scheduled recipe runs unattended up to its first confirmation gate.

**Safety baseline:** scheduled runs never auto-approve a gate: they pause and notify. An imported recipe shows its domains and gates before its first run. ✅ for scheduled runs (2026-12-22): a gate waits in the agent panel and a notification asks for the user's OK.

---

## M5 — Trust and reach ⬜

**Goal:** safe enough for sensitive accounts, and reachable from other tools.

- [x] Secrets vault (Electron `safeStorage`, backed by the OS keychain); `{{secret:name}}` placeholders filled by the browser driver, never shown to the model or written to logs. Landed early (2026-12-22, ADR-012): Settings → Secrets (name, site, value; values never sent back to the UI); filled only in `type` actions and only on the secret's site (no site: asks each time); every prompt, event, session and result masks all stored values; a stored value typed in full in a goal becomes its placeholder; the goal box warns about passwords in clear. Checked by unit tests and the L5 bench task `secrets-sign-in`, which fails if a value reaches a prompt
- [x] Accounts (2026-12-22, ADR-014): a login and password per site; the browser signs in by itself when the site shows its sign-in form, and hands codes, CAPTCHAs and refused passwords to the user. Checked by driver and loop tests and the L5 bench task `account-sign-in`
- [ ] Connectors (ADR-018): what the agent may use besides web pages. 🟡 Folders of this PC landed (2026-12-23): list, read text files, upload to a site after an OK; other kinds, such as MCP servers, still to do
- [ ] Safety bench L5: prompt-injection pages, deceptive buttons, exfiltration attempts
- [ ] Audit log: every action with timestamp, URL and screenshot; exportable
- [ ] Per-site permissions UI: allowed, ask, blocked
- [ ] External browser mode: drive the user's own Chrome through CDP, with a dedicated profile (ADR-002)
- [ ] CLI: `autobrowse run recipe.autobrowse.yaml --inputs contacts.csv`
- [x] MCP server exposing "run recipe" and "run goal" to other local agents, Claude Code first (2026-12-23, ADR-021: goals, automations, questions; not yet tried with a real model behind it)

**Done when:** L5 = 100 % with the default model; an automated check proves secrets never appear in prompts, logs or bench traces.

**Safety baseline:** the CLI and MCP entry points go through the same gates and allowlists as the UI; a gate reached without a human present pauses the run.

---

## M6 — v1.0 release ⬜

**Goal:** something anyone can install and trust.

- [ ] Installers: Windows (NSIS, signed), macOS (dmg, signed and notarized), Linux (AppImage and deb)
- [ ] Auto-update with signed releases, opt-out
- [ ] UI in English, with every string externalised (i18n) so the community can add translations
- [ ] Documentation site: getting started, writing good goals, recipes, providers, safety model, FAQ. 🟡 Landing page ready for GitHub Pages (2026-12-24, `docs/index.html`); the documentation itself is still to do
- [ ] Accessibility pass on the UI (keyboard navigation, screen readers)
- [ ] Resource use: low idle memory, model unloaded when idle

**Done when:** v1.0.0 is on GitHub Releases and the success metrics in `vision.md` are met.

---

## Later (post-1.0 ideas, unordered)

- Community recipe gallery: signed, reviewed, with required domains and gates shown before install
- Chrome extension front-end that talks to the local app
- Multiple tabs and parallel steps
- Voice goals through local speech-to-text
- Shared recipes for teams, self-hosted

## Changelog

- 2026-12-20: initial roadmap.
- 2026-12-21: M0 under way. Spikes A and B done (ADR-001, 002, 004 and 007 accepted); npm workspaces replace pnpm (ADR-010); action schema v1 and target highlighting landed early from M1; spike B follow-ups added to M1.
- 2026-12-21: first natural-language runs on real Wikipedia with a model the user supplied (Qwen2.5-VL 7B): 3/3 goals done; bench 6/7.
- 2026-12-21: priority change requested by the maintainer: the app hosts and downloads its own models. M3's built-in runtime, catalog and downloader move up and ship with the M1 agent loop.
- 2026-12-21: the maintainer asked for Dexter-1 0.8B (SteelmanLabs), a mouse-control model, as an optional second model: added to M3 (ADR-011), with L3 bench tasks that need pixel-level mouse work.
- 2026-12-21: the maintainer asked for an app organised like a taskbar, with sections for the browser, the model market, sessions and automations: the Sessions part of M2's run history and the Automations part of M4's recipes landed early, on interim JSON storage (ADR-008).
- 2026-12-22: the maintainer hit an Instagram cookie prompt the agent did not refuse (the dialog sat after 100 language options, past the snapshot limit). Automatic cookie refusal from M2's safety baseline landed early, with modal-first snapshots, collapsed option lists, a consent gate and two L4 bench tasks.
- 2026-12-22: the maintainer asked for no menu bar, a GPU/CPU choice, no model loading at start-up, any OpenAI-compatible server or cloud provider, a Serve button in the Hugging Face search, a Settings section (theme, language, version) and the secrets vault. The vault moves up from M5 (ADR-012); cloud providers land as an explicit opt-in (ADR-003 update).
- 2026-12-22: "continue the features": M1's last items (visible-area snapshots, 15 L1/L2 tasks with repeated runs) and the core of M2 (planner, plan editor, step executor with checks, run controls, domain allowlist) landed.
- 2026-12-22: the maintainer asked for automations programmed from the app like Zapier, with schedules (every day, chosen times) and runs inside: workflows (ADR-013) and M4's scheduler landed early.
- 2026-12-22: the maintainer asked for saved accounts with automatic sign-in (ADR-014, added to M5 and landed early) and a Models section made of cards, with an easier way to add a local server.
- 2026-12-23: the maintainer asked for a plan built as the agent goes: live plans (ADR-015) landed as an experimental mode, with fixes to actions (boxes, guessed addresses, repetitions, long pages). Direct runs became the default, because plans did worse once the bench could no longer reach real websites.
- 2026-12-23: the maintainer asked for far fewer tests while prototyping: the suite went from about 200 tests to about 100 and long model benches stopped. Model scores since then come from single short passes: rough indications only.
- 2026-12-23: the maintainer asked for replay without the model, one run per CSV row, and CSV and JSON export (ADR-016): most of M4 landed.
- 2026-12-23: after a run on Amazon, the maintainer asked for the agent to ask the user when it does not know (ADR-017). Human checks are now always handed to the user.
- 2026-12-23: the maintainer asked for folders the agent can use, to upload images to a site for example, and for a connector system: connectors (ADR-018) landed in M5, with folders as the first kind.
- 2026-12-23: the maintainer asked for fewer anti-bot blocks. Hiding the automation stays a non-goal; pauses between pages and rows, and a clean stop when a site refuses, landed instead (ADR-019).
- 2026-12-23: after two runs stuck on TikTok's sign-in page, the maintainer questioned the agent's approach: it fails too easily, misses options on the screen and loops. The code now deals with sign-in pages, closes the actions that lead nowhere and shows unmarked clickable elements (ADR-020). M2's login handoff landed with it.
- 2026-12-23: the maintainer asked to use AutoBrowse from Claude Code: the MCP server moved up from M5 and landed (ADR-021).
- 2026-12-23: new positioning from the maintainer: a simple portal for creating local web automations, guided by a small LLM, instead of an autonomous agent. The model gets what it does well (understand a simple page, fill known fields, check a condition, extract, summarize), then the automation is saved or scheduled. Blocks, drafts and the new home landed (ADR-022); M4 renamed and moved first; M1 and M2 parked.
- 2026-12-24: the maintainer asked for the bundled demo page of M3's onboarding: it landed with an automation ready to run on it.
- 2026-12-24: the maintainer asked for a landing page on GitHub Pages: it landed early from M6's documentation site.
- 2026-12-24: the maintainer asked to be able to click through a task themselves with a Record button and have it done again: demonstration mode moved up from the post-1.0 ideas to M4 and landed (ADR-023).
