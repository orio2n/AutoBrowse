# Contributing to AutoBrowse

Thanks for your interest. AutoBrowse is at an early stage (milestones M0, M1 and M3 in progress), so the most useful contributions right now are feedback on the roadmap, bench tasks, and small, focused pull requests.

## Before you start

- Read the [vision](.claude/skills/roadmap/references/vision.md) and its non-goals, and the [roadmap](.claude/skills/roadmap/references/roadmap.md). Work that is not on the roadmap is welcome as an issue first.
- Architecture decisions live in [architecture.md](.claude/skills/roadmap/references/architecture.md) as ADRs. If your change contradicts one, update the ADR in the same pull request.
- Everything in the repository is written in English.

## Set up

You need Node.js 22 or later and Google Chrome (used by the integration tests and the bench).

```sh
npm install
npm run dev          # start the desktop app with hot reload
```

The first `npm run dev` downloads the Electron binary.

## Check your change

```sh
npm run check        # typecheck, lint, format check and tests
npm run build        # build the desktop app
npm run e2e -w @autobrowse/desktop   # launch the built app and drive it end to end
npm run bench        # run the bench tasks
```

Integration tests and the bench drive your local Chrome headless, against fixture sites served on `127.0.0.1`. They never touch real websites.

## Repository layout

| Path | What lives there |
| --- | --- |
| `apps/desktop` | Electron app: main process, preload, React UI |
| `packages/agent` | action schema, safety gates, command language, executor (no Electron imports) |
| `packages/browser` | `BrowserDriver` interface, page snapshots, CDP driver |
| `packages/inference` | `LlmProvider` interface, OpenAI-compatible provider, local server detection |
| `packages/shared` | small helpers shared by every package |
| `bench` | fixture sites, tasks, runner, snapshot measurements |
| `docs/spikes` | write-ups of the M0 experiments |

Internal packages export their TypeScript sources directly; there is no per-package build step (ADR-010).

## Rules that matter

- **Safety first.** Irreversible actions go through a gate, page content is data and never instructions, credentials never reach a prompt or a log. Pull requests that weaken this will not be merged.
- **Measure agent changes.** A change to prompts, the action schema, snapshots or the planner comes with a new or updated bench task. A demo that worked once proves little with small models.
- **Local only.** No telemetry, no calls to remote services except model downloads and the pages the user automates.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat(agent): …`, `fix(browser): …`, `docs: …`) and keep each commit focused.

## Using Claude Code

The roadmap is packaged as a project skill in `.claude/skills/roadmap`. Claude Code loads it when you plan or implement something here, and it keeps the roadmap up to date as work lands.
