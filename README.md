# AutoBrowse

**Local AI that drives your browser, step by step.**

> 🚧 **Status: early development (milestone M0).** The desktop app opens pages in its embedded browser and lets you drive them with commands, with confirmation before risky actions. The AI agent that turns a goal into steps arrives in M1.

AutoBrowse is an open-source desktop app that automates tasks in a browser with AI models running **entirely on your computer**. Download a model from the built-in marketplace in one click, describe what you want in plain language, and AutoBrowse turns it into a list of steps you can read, edit and run, in an embedded Chromium browser right in front of you.

Think of [Atomic Chat](https://atomic.chat/), but instead of chatting with a local model, you put it to work in your browser.

## Why AutoBrowse

- **Private by design.** Models, pages and data stay on your machine. No account, no subscription, no telemetry.
- **You stay in control.** The plan is visible and editable, sensitive actions (submit, pay, send, delete) ask first, and you can stop or take over at any moment.
- **Built for everyday hardware.** Designed for small open models (3–8B) on a 16 GB laptop. A GPU helps but is not required.
- **Automations that last.** A task that worked once becomes a recipe that replays without the model, and repairs itself when a site changes.

## How it will work

1. **Pick a model.** AutoBrowse detects your hardware and recommends models that fit. One click downloads it.
2. **Describe a goal.** *"Download my latest invoice from supplier-portal.example and save it in Documents/Invoices."*
3. **Review the plan.**
   1. Open supplier-portal.example (if you are not signed in, AutoBrowse hands over so you log in yourself)
   2. Go to Billing, then Invoices
   3. Download the most recent invoice (asks for confirmation)
   4. Save it as `Invoices/2026-12.pdf`
4. **Watch it run.** Each action is highlighted in the embedded browser and written to a live log. Pause, reword a step, or take over whenever you like.
5. **Save and reuse.** Keep it as a recipe, run it with other inputs (one run per row of a CSV, for example), or schedule it.

## Planned features

| Feature | Milestone |
| --- | --- |
| Embedded Chromium browser in an isolated profile | M0 |
| Natural-language instruction → agent acts until done, with a live log and Stop button | M1 |
| Works with local servers you already run: Atomic Chat, Ollama, LM Studio, llama.cpp | M1 |
| Confirmation before submits, downloads and other irreversible actions | M1 |
| Goal → editable step-by-step plan, with pause, retry and run-from-step | M2 |
| Login handoff, mid-run questions, variables passed between steps | M2 |
| Built-in model marketplace with hardware-aware recommendations and one-click download | M3 |
| Built-in llama.cpp runtime (GGUF; CUDA, Metal, Vulkan or CPU) | M3 |
| Recipes: save, replay without the model, self-heal, CSV inputs, scheduling | M4 |
| Secrets vault, audit log, per-site permissions, your own Chrome, CLI and MCP | M5 |
| Signed installers for Windows, macOS and Linux; auto-update; translatable UI | M6 |

## Use your own local models

AutoBrowse ships its own runtime (llama.cpp through [node-llama-cpp](https://github.com/withcatai/node-llama-cpp)) for GGUF models from the marketplace or from Hugging Face. You can also point it at any local OpenAI-compatible server:

| Provider | Default endpoint |
| --- | --- |
| [Atomic Chat](https://atomic.chat/) | `http://localhost:1337/v1` |
| [Ollama](https://ollama.com/) | `http://localhost:11434/v1` |
| [LM Studio](https://lmstudio.ai/) | `http://localhost:1234/v1` |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) `llama-server` | `http://localhost:8080/v1` |

## Optional mouse model: Dexter-1

Some pages cannot be driven through numbered elements: sliders built from plain `div`s, drag and drop, maps, canvases. For those, AutoBrowse can hand the mouse work to [Dexter-1 0.8B](https://huggingface.co/SteelmanLabs/Dexter-1-0.8B) by Steelman Labs, a small model that watches the page and moves a pointer. The chat model still plans; it gets one more action, `gesture`, such as *"Drag the parcel into the drop zone"*.

- Dexter acts only inside the embedded browser, with a visible pointer, and never takes over your own mouse.
- Every press it makes goes through the same safety checks as a click.
- It needs its own Python server ([Steelman-Labs/dexter](https://github.com/Steelman-Labs/dexter)), which AutoBrowse installs on request from the Models tab (about 4 GB with PyTorch), and an NVIDIA GPU.
- Put a download of the model in `models/Dexter-1-0.8B` inside the data folder, then turn it on in **Models → Mouse model**.

## Architecture

```mermaid
flowchart LR
  U([You: a goal in plain language]) --> P[Planner]
  P --> S[Editable steps]
  S --> X[Step executor]
  X <-->|page snapshot / action| B[Embedded Chromium<br/>isolated profile]
  X <-->|prompt / JSON action| M[Local model<br/>built-in llama.cpp, or<br/>Atomic Chat · Ollama · LM Studio]
  X --> G{Sensitive action?}
  G -->|asks first| U
  X --> R[(Recipes and run history)]
  K[Model marketplace] --> M
```

- **Desktop shell:** Electron and TypeScript, so the browser is the same Chromium on every OS.
- **Browser control:** Chrome DevTools Protocol behind a `BrowserDriver` interface.
- **What the model sees:** a compact accessibility-tree snapshot with numbered elements, not raw HTML, which keeps small models accurate.
- **What the model returns:** one JSON action per turn, constrained by a schema.
- **Recipes:** YAML files holding natural-language steps plus a cache of resolved actions for fast, deterministic replay.

The full design and its decision records live in [`.claude/skills/roadmap/references/architecture.md`](.claude/skills/roadmap/references/architecture.md).

## Roadmap

| # | Milestone | Outcome | Status |
| --- | --- | --- | --- |
| M0 | Foundations and spikes | Monorepo, CI, and the three riskiest techniques proven | 🟡 |
| M1 | First agent loop | One instruction, and the agent acts in the embedded browser until done | 🟡 |
| M2 | Step-by-step plans | Goal → editable plan → executed and verified step by step | ⬜ |
| M3 | Local models and marketplace | One-click model download and a built-in runtime, no terminal | 🟡 |
| M4 | Recipes | Save, replay without the model, self-heal, schedule | ⬜ |
| M5 | Trust and reach | Secrets vault, hardened safety, external Chrome, CLI and MCP | ⬜ |
| M6 | v1.0 release | Signed installers, auto-update, docs, translatable UI | ⬜ |

The agent is proven first with local servers people already run (M0–M2); the marketplace and built-in runtime follow (M3). Details, acceptance criteria and the changelog: [`roadmap.md`](.claude/skills/roadmap/references/roadmap.md). The vision, target users and non-goals: [`vision.md`](.claude/skills/roadmap/references/vision.md).

## Target hardware

- Windows or Linux with 16 GB RAM and an 8 GB VRAM GPU
- Mac with Apple silicon and 16 GB of memory
- CPU-only with 16 GB RAM works too, more slowly

## Responsible use

AutoBrowse does on your behalf what you could do yourself in a browser. It does not bypass CAPTCHAs, bot detection or paywalls: when one shows up, it hands control back to you. Respect the terms of service of the sites you automate.

## Try it (developers)

There is no installer yet. With Node.js 22+ and Google Chrome installed:

```sh
npm install
npm run dev
```

The app opens with an embedded browser. Type an address, then drive the page from the **Commands** box: `click 3`, `submit 7 cats`, `select 4 France`, `press Enter`, `scroll down`, or `help`. The **What the model sees** panel shows the page snapshot the agent will read. Actions that look irreversible wait for **Allow once**.

`npm run check` runs typecheck, lint, format check and tests; `npm run bench` runs the bench tasks.

## Contributing

The project is at an early stage, and feedback on the roadmap is the most useful contribution right now: open an issue or a discussion. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and rules.

If you use [Claude Code](https://claude.com/claude-code), the plan is packaged as a project skill in [`.claude/skills/roadmap`](.claude/skills/roadmap/SKILL.md). It loads automatically when you plan or implement something, and keeps the roadmap up to date as work lands.

## License

To be decided: Apache-2.0 is proposed (see ADR-009 in the architecture document).

## Trademarks

AutoBrowse is an independent project, not affiliated with Google or with Atomic Chat. Chrome is a trademark of Google LLC.
