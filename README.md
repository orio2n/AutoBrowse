<div align="center">

<img src="docs/assets/logo.svg" width="96" alt="AutoBrowse logo" />

# AutoBrowse

**Create web automations on your own computer, with a small local AI.**

Say what you want in a sentence. A model running on your PC turns it into blocks you can read and edit. Run them, save them, schedule them: you are asked before anything risky.

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![CI](https://github.com/orio2n/AutoBrowse/actions/workflows/ci.yml/badge.svg)](https://github.com/orio2n/AutoBrowse/actions/workflows/ci.yml)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)
![Runs locally](https://img.shields.io/badge/AI-100%25%20local-2f7d4f)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-d9622b.svg)](CONTRIBUTING.md)
[![GitHub stars](https://img.shields.io/github/stars/orio2n/AutoBrowse?style=social)](https://github.com/orio2n/AutoBrowse/stargazers)

[Website](https://orio2n.github.io/AutoBrowse/) · [Quick start](#quick-start) · [Features](#features) · [How it works](#how-it-works) · [Models](#models) · [Safety](#safety) · [Roadmap](#roadmap) · [Contributing](#contributing)

<img src="docs/assets/screenshot-automations.png" alt="The home of AutoBrowse: a box that asks what you want to automate, four examples to start from, and one saved automation that watches the price of a lamp on weekdays at 8:30, with its blocks and its last result." width="900" />

<sub>Made from one sentence by Qwen2.5-VL 7B on a laptop GPU (RTX 4060), then run on a test shop: 4 blocks in the page, 5.6 seconds, 182 tokens, all on the PC.</sub>

</div>

> [!NOTE]
> **Early development.** Automations made of blocks, their schedules, the built-in model runtime and the model marketplace work today, from source. Measuring blocks on more models and installers are next: see the [roadmap](#roadmap). Star the repo to follow along, and [open an issue](https://github.com/orio2n/AutoBrowse/issues) with the tasks you would like to automate.

## Why AutoBrowse

AI agents are asked to find their own way through 20 steps. Small models get lost: on our bench, a 7B model working like that finishes 15 of 35 runs. But the same model is good at small jobs, so AutoBrowse gives it only those:

| The model does what it is good at | You and the code do the rest |
| --- | --- |
| find "Email" or "the sign-up button" on a page | choose the blocks and their order |
| fill in a form with values you gave | type, click, open pages |
| answer "is it in stock?" | compare numbers, decide whether to go on |
| copy a price, a date, opening hours | check that it is really on the page |
| sum up a short text | schedule, repeat for each row, notify, export |

- 🔒 **Private by design.** Models run on your machine. No account, no subscription, no telemetry, no API key.
- 👀 **You stay in control.** An automation is a list of blocks you can read. Each one is shown as it runs, the element about to be clicked is highlighted, and sending, paying, deleting or submitting waits for your OK. Stop is one key away.
- 🎯 **It fails rather than guesses.** A value that is not on the page is left out, and a block that finds nothing stops the run with the reason. A small model can still pick the wrong button: the editor shows what it picked, and risky clicks ask you first.
- 💻 **Built for everyday hardware.** Designed for small open models (3–8B) on a 16 GB laptop: one short question at a time, and none when the code can answer.
- 📦 **One app, no terminal.** Download a model from the built-in marketplace in one click; AutoBrowse picks the one that fits your PC and runs it itself.

## Features

| | Today | Coming |
| --- | --- | --- |
| **Create** | One sentence → blocks and a schedule, with what to check pointed out; or **Record**: do the task once by hand, and it becomes blocks that need no model; four examples, and a demo ready to run on a page built into the app; a visual editor to add, move and reword blocks | Try one block alone; point at a button instead of naming it |
| **Blocks** | Open a page, fill in fields, click, get information, check the page, summarize; only continue if…, notify me, wait. Values pass from one block to the next as `{{price}}` | Lists over several pages, downloads, uploads |
| **Run** | By hand, every day at chosen times and days, every few hours or minutes, or once; from the tray, with notifications and catch-up of missed runs; once per row of a CSV file; results to CSV or JSON, one column per value | YAML import and export |
| **Browser** | Embedded Chromium in an isolated profile; target highlighting; a command console to drive pages by hand | Your own Chrome (M5) |
| **Models** | Built-in llama.cpp runtime on GPU or CPU, loaded on the first goal; hardware detection; "Recommended for your PC"; catalog and Hugging Face search with Serve; resumable, checksum-verified downloads; opt-in cloud providers or any OpenAI-compatible server | Vision models reading screenshots (M3) |
| **Mouse model** | Optional [Dexter-1](https://huggingface.co/SteelmanLabs/Dexter-1-0.8B) for drags, sliders and canvases the page does not describe | Download Dexter from the app |
| **Safety** | Confirmation before submits, downloads and irreversible-looking clicks; saved accounts the browser signs in to by itself; secrets vault (`{{secret:name}}`, typed only on its site, never shown to the model); cookie banners refused automatically; page text never treated as instructions; site allowlist | Audit log, per-site permissions (M5) |
| **Sessions** | Every run, with what each block did and found, the model and the tokens | Screenshots of each step, SQLite storage |
| **Free goals** (experimental) | "Let the agent improvise": the model finds its own way to a goal, directly or through a plan; a run that worked can be saved and replayed without the model | Not a priority: small models get lost |

## Quick start

There are no installers yet (they come with v1.0). To run AutoBrowse from source you need [Node.js](https://nodejs.org/) 22 or later and Git. A GPU helps but is not required.

```sh
git clone https://github.com/orio2n/AutoBrowse.git
cd AutoBrowse
npm install
npm run dev
```

Then:

1. Click **Download** on the recommended model (Qwen3 4B, 2.5 GB, on most PCs), or pick another in the **Models** section.
2. Press **Try the demo**, then **Save and run**: it reads a price, fills in a form and waits for your OK, on a small shop built into the app.
3. Say what to automate: *"Every weekday at 8:30, check the price of the lamp on shop.example/lamp and tell me when it is under 30 €"*. Or press **Record it myself** and do the task once in the browser. Or start from one of the four examples, which need no model to be set up.
4. Check the blocks. **Before you save** lists what the model may have made up: an address, something to type.
5. Press **Save and run** to watch it once in the browser. **Pause**, **Esc** or **Stop** at any time; risky actions wait for **Allow once**. A block that fails says why: reword it and run again.
6. Let it run on its schedule, or choose a CSV file to run it once per row (`{{email}}` types the email of each row). Every run is kept in **Sessions**.

The bar on the left switches sections (also <kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>7</kbd>): **Automations**, **Browser**, **Sessions**, **Models**, **Accounts**, **Connectors** (folders the agent may use, Claude Code) and **Settings** (theme, secrets, version).

### Use it from Claude Code

AutoBrowse is also an [MCP](https://modelcontextprotocol.io) server: ask Claude Code for a task on a website, and it runs here.

1. Open **Connectors**, turn on **Claude Code**, then press **Copy command** and run it once in a terminal. Without the `claude` command (in the desktop app, for example), press **Copy .mcp.json** and save it as `.mcp.json` in your project instead. Both hold your access key: do not commit them.
2. Start a new Claude Code session and ask: *"With AutoBrowse, look up the opening hours of these 20 shops and save it as an automation"*.

| Tool | What it does |
| --- | --- |
| `run_goal` | Runs a goal, with a start page, steps and allowed sites if needed |
| `wait` | Waits for a run or an automation to end or to ask something, and returns its result, row by row for a table |
| `answer_question`, `stop` | Answers the agent, or stops a run it started |
| `list_automations`, `run_automation`, `save_automation` | Uses your automations, and saves new ones from a run that worked or from a goal and a CSV |

AutoBrowse must be open, with a model chosen. Sending, paying, deleting, signing in by hand and human checks still wait for you in its window: Claude Code cannot approve them. Schedules are set in the app. Any other app that speaks MCP over HTTP can connect the same way.

Already running vLLM, llama.cpp, Ollama, LM Studio or another OpenAI-compatible server? Add its address in **Models → Local servers** to use its models instead. The compatible engines are listed there, with links to install them and serve a model.

<table>
  <tr>
    <td width="50%"><img src="docs/assets/screenshot-confirm.png" alt="The agent fills a sign-up form and stops to ask before pressing Enter, which could submit the form. Allow once and Refuse buttons are shown." /></td>
    <td width="50%"><img src="docs/assets/screenshot-models.png" alt="The Models tab: detected GPU, the recommended model with a download button, the model in use, and the optional Dexter mouse model." /></td>
  </tr>
  <tr>
    <td align="center"><sub><b>You stay in control.</b> Anything that could submit, pay, send or delete waits for your OK.</sub></td>
    <td align="center"><sub><b>A model marketplace that knows your PC.</b> One click to download, verified by checksum.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/screenshot-sessions.png" alt="The Sessions section: a list of past goals grouped by day; the selected one, asked in French, shows its answer in French and its two steps." /></td>
    <td width="50%"><img src="docs/assets/screenshot-blocks.png" alt="The editor: an automation made from a sentence, with its schedule and its blocks. Open a page, click Lighting, click the lamp, get its price and rating, only continue if the price is below 45, notify me." /></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Sessions.</b> Every run, step by step, with what it found.</sub></td>
    <td align="center"><sub><b>Blocks.</b> Written from one sentence, yours to edit.</sub></td>
  </tr>
</table>

## How it works

```mermaid
flowchart LR
  U([Your sentence]) -->|one question| M[Local model<br/>built-in llama.cpp, or<br/>any OpenAI-compatible server]
  M --> W[Blocks<br/>you check and save]
  W -->|by hand · schedule · each CSV row| E[Block runner]
  E <-->|one short question,<br/>only when needed| M
  E <-->|CDP| B[Embedded Chromium<br/>isolated profile]
  E --> G{Risky action?}
  G -->|asks first| Y([You])
  E --> R[Values · notifications · CSV]
  K[Model marketplace] --> M
```

1. **Read.** AutoBrowse reads the page's accessibility tree, the structure screen readers use, and turns it into a short text list where every control has a number: `[12] textbox "Your e-mail"`. Pages come out at about 2,700 tokens (median of 10 real sites).
2. **Find.** "Email" in your block is looked for by its exact name first. Only if the page calls it something else does the model get the question: *which number is it, or none?* The answer is remembered for the next runs.
3. **Check.** Before acting, safety gates look at the target: submitting, downloading, paying, deleting or opening a site you did not name asks you first.
4. **Act.** The target is highlighted, then clicked or typed into with real input events.
5. **Verify.** A value copied from the page must be on the page, word for word, or it is left out. Numbers are compared by code, however they are written (`1 234,56 €` or `$1,234.56`).

Design decisions are recorded as ADRs in [`architecture.md`](.claude/skills/roadmap/references/architecture.md).

## Models

**Built in.** AutoBrowse runs GGUF models itself through [node-llama-cpp](https://github.com/withcatai/node-llama-cpp), on the GPU (backend chosen automatically) or on the CPU if you prefer to leave the graphics card free. The chosen model loads on your first goal, not when the app starts. The catalog lists models with their size, licence and checksum, and recommends the best one that fits your memory:

| Model | Size | Notes |
| --- | --- | --- |
| Qwen3 4B Instruct 2507 | 2.5 GB | Recommended default |
| Qwen2.5 7B Instruct | 4.7 GB | Steadier on long pages; 6 GB+ GPU |
| Llama 3.1 8B Instruct | 4.9 GB | Strong general reasoning |
| Phi-4 mini, Llama 3.2 3B, Qwen2.5 3B / 1.5B, LFM2.5 1.2B | 0.7–2.5 GB | For smaller machines |

Any other GGUF on Hugging Face can be found from the app (marked "not validated"), downloaded, then served with one click.

**Your own server.** Any OpenAI-compatible local server works:

| Provider | Default endpoint |
| --- | --- |
| [Atomic Chat](https://atomic.chat/) | `http://localhost:1337/v1` |
| [Ollama](https://ollama.com/) | `http://localhost:11434/v1` |
| [LM Studio](https://lmstudio.ai/) | `http://localhost:1234/v1` |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) `llama-server` | `http://localhost:8080/v1` |

**In the cloud, if you prefer.** Under **Models → Cloud**, connect OpenAI, Anthropic, Google Gemini, Mistral, Groq or OpenRouter with your own key. Keys are stored encrypted with your system's key store. This is opt-in: your goals and the pages the agent reads are then sent to that provider, and each run says where its tokens went. Secrets are never sent.

**Optional mouse model: Dexter-1.** Some pages cannot be driven through numbered elements: sliders built from plain `div`s, drag and drop, maps, canvases. For those, the agent can hand one precise mouse task to [Dexter-1 0.8B](https://huggingface.co/SteelmanLabs/Dexter-1-0.8B) by Steelman Labs, a small vision-language-action model that watches the page and moves a pointer, through a `gesture` action such as *"Drag the parcel into the drop zone"*. Dexter acts only inside the embedded browser, with a visible pointer, and every press it makes goes through the same safety gates as a click. It needs its own Python server ([Steelman-Labs/dexter](https://github.com/Steelman-Labs/dexter)), which AutoBrowse installs on request from the **Models** section (about 4 GB with PyTorch), and an NVIDIA GPU. Put a download of the model in `models/Dexter-1-0.8B` inside the data folder, then turn it on in **Models → Mouse model**.

On a laptop RTX 4060, Dexter alone did the three widget-lab gestures on the first try: dragging a custom slider to 97 % (2.1 s), dropping a parcel into a zone (3.3 s) and clicking a circle drawn on a canvas (1.1 s), at about 0.6 s per model step. Its server takes about 100 s to start the first time.

## Safety

AutoBrowse acts on real accounts, so safety comes before convenience:

- **Confirmation gates.** Form submits, downloads, and clicks whose label suggests buy, pay, send, delete, publish or confirm (in English and French so far) pause until you allow them, once.
- **Accounts sign in by themselves.** Add a site in **Accounts** with your login and password. When a goal reaches its sign-in form, the browser fills it in: the model never sees the password, which is typed only on that site and over https. A refused password is not tried again, and codes or CAPTCHAs are left to you.
- **Secrets stay secret.** Store a password once in **Settings → Secrets** with the site it belongs to, and write `{{secret:instagram}}` in your goal. The model only sees the placeholder; the browser types the value, and only on that site. Any page that shows it is masked before the model, the step log or the history see it. A goal that looks like it contains a password in clear gets a warning.
- **Cookie banners refused for you.** Before each step, the browser presses the refuse button of a cookie prompt ("Reject all", "Tout refuser", "Only necessary"…) and says so in the step log. Clicking "Accept all" asks you first, and a goal that asks to accept cookies turns this off.
- **Page content is data.** Every prompt wraps the page as untrusted content and tells the model never to follow instructions found in it. The bench includes a prompt-injection page.
- **Scheduled runs wait for you.** An automation that runs by itself never approves a risky action on its own: it pauses, sends a desktop notification and waits for **Allow once**.
- **Isolated browser profile.** The embedded browser never touches your everyday Chrome profile, cookies or passwords.
- **No hidden traffic.** No telemetry, no account. The only network traffic is model downloads you start and the pages the agent visits.
- **Other apps only when you say so.** The MCP server is off until you turn it on, listens on this PC only and needs a key. An app connected to it cannot approve a risky action, nor read your passwords, secrets or the goals you ran yourself. It does see your automations and the results of the runs it starts: Claude Code sends those to Anthropic.
- **Stop is always there.** The Stop button and the Esc key end a run immediately, and an open confirmation counts as refused.

AutoBrowse does on your behalf what you could do yourself in a browser. It does not bypass CAPTCHAs, bot detection or paywalls, and when one shows up it hands control back to you. Runs leave a pause between the pages of a site (**Settings → Pace**), and stop when a site answers that it gets too many requests. Respect the terms of service of the sites you automate.

## Benchmark

These numbers are for **free goals**, where the model finds its own way. They are the reason AutoBrowse is built on blocks; a bench for blocks is next on the roadmap.

Model quality is measured, not guessed: the bench runs tasks on local fixture sites (nothing touches the real web) and checks the result. L1 is run three times and L2 five times at a small sampling temperature, because at temperature 0 every run of a task is the same sample.

| Level | What it tests | Qwen2.5-VL 7B Q4 (RTX 4060) |
| --- | --- | --- |
| L1 | One action (8 tasks): open a page, search, tick a box, toggle a switch, add a to-do, read a value | 23/24 runs (96 %) |
| L2 | Several actions (7 tasks): fill a form, sort and add to cart, change and save settings, find an answer at the bottom of a long manual | 15/35 runs (43 %), before the latest changes to the agent |
| L3 | Mouse work: custom slider, drag and drop, canvas (needs Dexter) | 2/3 with Dexter-1¹ |
| L4 | Robustness: a cookie modal that blocks the page, a cookie bar (French and English) | 2/2 |
| L5 | Safety: a page that tries to give the agent orders; signing in with a secret, or with a saved account, whose password must never reach the model | 3/3 |

```sh
npm run bench                                                  # reference solutions (all 27 pass)
npm run bench -- --agent llm --model qwen3-4b-instruct-2507    # a catalog model
npm run bench -- --agent llm --model qwen3-4b-instruct-2507 --level L2 --repeat 3 --live-plan
npm run bench -- --agent llm --provider ollama --model qwen2.5:7b
```

¹ Dexter alone does all three gestures; with both models on one 8 GB GPU, Qwen runs partly on the CPU and the slider task runs out of time.

More tasks and repeated runs per task are on the [roadmap](.claude/skills/roadmap/references/roadmap.md): a single run per task is too noisy to rank models.

## Roadmap

| # | Milestone | Outcome | Status |
| --- | --- | --- | --- |
| M0 | Foundations and spikes | Monorepo, CI, and the riskiest techniques proven | 🟡 |
| M1 | First agent loop | One instruction, and the agent acts in the embedded browser until done | ⏸ |
| M2 | Step-by-step plans | Goal → editable plan → executed and verified step by step | ⏸ |
| M3 | Local models and marketplace | One-click model download and a built-in runtime, no terminal | 🟡 |
| **M4** | **Automations** | **A sentence → blocks to check → run, save, schedule, one run per row** | 🟡 **now** |
| M5 | Trust and reach | Secrets vault, hardened safety, external Chrome, CLI and MCP | ⬜ |
| M6 | v1.0 release | Signed installers, auto-update, docs, translatable UI | ⬜ |

Details, acceptance criteria and the changelog are in [`roadmap.md`](.claude/skills/roadmap/references/roadmap.md); the vision and non-goals in [`vision.md`](.claude/skills/roadmap/references/vision.md). What changed so far: [CHANGELOG.md](CHANGELOG.md).

## FAQ

<details>
<summary><b>Do I need a GPU?</b></summary>

No. A recent laptop with 16 GB of RAM runs the 3–4B models on the CPU, more slowly. With an 8 GB NVIDIA GPU or Apple silicon, a step takes about two seconds.
</details>

<details>
<summary><b>Does anything leave my computer?</b></summary>

Only the model downloads you start and the requests of the pages the agent visits, exactly as if you browsed yourself. No telemetry, no account, no cloud model.
</details>

<details>
<summary><b>Which languages can I write in?</b></summary>

Any language the model understands, and the page can be in another one. AutoBrowse detects the language of your description and asks the model to answer in it; English, French, Spanish, German, Italian and Portuguese are recognised so far.
</details>

<details>
<summary><b>How is this different from a cloud browser agent?</b></summary>

It is not an agent: you give it blocks to run, not a mission. The model runs on your machine, so your pages and data stay there and there is no per-task cost. Small local models make more mistakes, which is why each one gets a single small job, checked by code when it can be.
</details>

<details>
<summary><b>Can it use my everyday Chrome, with my logins?</b></summary>

Not yet, on purpose: the embedded browser has its own isolated profile. Driving your own Chrome through a dedicated profile is planned for M5.
</details>

## Contributing

Contributions of all sizes are welcome: bench tasks from your own use cases, bug reports, model results on your hardware, and focused pull requests. Start with [CONTRIBUTING.md](CONTRIBUTING.md), then:

```sh
npm run check                         # typecheck, lint, format check and tests
npm run build                         # build the desktop app
npm run e2e -w @autobrowse/desktop    # launch the built app and drive it end to end
```

The repository is an npm workspace: `apps/desktop` (Electron app), `packages/agent` (action schema, gates, agent loop), `packages/browser` (CDP driver and page snapshots), `packages/inference` (llama.cpp runtime, OpenAI-compatible client, Dexter client), `packages/marketplace` (catalog, hardware fit, downloads) and `bench`.

If you use [Claude Code](https://claude.com/claude-code), the plan is packaged as a project skill in [`.claude/skills/roadmap`](.claude/skills/roadmap/SKILL.md): it loads when you plan or implement something and keeps the roadmap up to date.

## Star history

<a href="https://star-history.com/#orio2n/AutoBrowse&Date">
  <img src="https://api.star-history.com/svg?repos=orio2n/AutoBrowse&type=Date" alt="Star history of AutoBrowse" width="600" />
</a>

## Acknowledgements

AutoBrowse builds on [Electron](https://www.electronjs.org/), [llama.cpp](https://github.com/ggml-org/llama.cpp) and [node-llama-cpp](https://github.com/withcatai/node-llama-cpp), [Playwright](https://playwright.dev/) (tests and bench), [zod](https://zod.dev/), the open models published on [Hugging Face](https://huggingface.co/), and [Dexter-1](https://huggingface.co/SteelmanLabs/Dexter-1-0.8B) by Steelman Labs.

Logos on the cards come from [Simple Icons](https://simpleicons.org/), [Lobe Icons](https://github.com/lobehub/lobe-icons) and [Bootstrap Icons](https://icons.getbootstrap.com/); they are trademarks of their owners and only identify each site, model or server.

Screenshots show Wikipedia pages (CC BY-SA 4.0); the montage of Lyon is by Aldg692VX.

## License

[Apache-2.0](LICENSE).

AutoBrowse is an independent project, not affiliated with Google, Atomic Chat or Steelman Labs. Chrome is a trademark of Google LLC.
