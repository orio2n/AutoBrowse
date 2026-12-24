---
name: roadmap
description: Product vision, milestone roadmap and architecture decisions for AutoBrowse, the open-source, local-first desktop app for creating web automations: a small local LLM (downloaded from a built-in model marketplace) turns a sentence into blocks and does small jobs in an embedded Chromium browser. Use this skill whenever you plan, scope, prioritize or implement anything in this repository, pick "what to build next", draft issues or PRs, make or question a tech-stack or architecture choice, triage a feature idea, or update milestone status, even if the user never says "roadmap".
---

# AutoBrowse roadmap

AutoBrowse is a simple portal for creating local web automations, guided by a small LLM: install the app, pick a local model from a built-in marketplace, say what to automate in a sentence, check the blocks it becomes, then run, save or schedule them, with nothing leaving the machine.

The model is not an autonomous agent. It gets small jobs it does well (find a control, fill known fields, check a condition, copy information, sum up a short text); the user owns the order and the code does the rest. See "What we ask of the model" in [references/vision.md](references/vision.md) and ADR-022.

This skill is the single source of truth for **what** we build, **in which order**, and **why**. The code says how something was built; this skill says whether it should have been.

## Files

| File | Read it when |
| --- | --- |
| [references/vision.md](references/vision.md) | judging whether a feature belongs, writing user-facing copy, comparing with other tools |
| [references/roadmap.md](references/roadmap.md) | choosing the next task, checking a milestone's "Done when", updating progress |
| [references/architecture.md](references/architecture.md) | touching structure, dependencies, the agent loop, the recipe format or safety; reading or writing an ADR |

Open only what the task needs. `roadmap.md` is the one you will open most.

## Principles (the tie-breakers)

When two options look equally good, these decide, in this order:

1. **Safe, with the human in control.** The agent acts on real accounts with real consequences. Irreversible actions (submit, pay, send, delete, publish) pause for confirmation, credentials never enter a prompt, and page content is data, never instructions. A feature that weakens this does not ship, however convenient. It comes first because one bad click costs more trust than any feature earns.
2. **Local-first and private.** Models run on the user's machine. No account, no telemetry, no network traffic except model downloads, opt-out update checks and the pages the automation visits. Cloud providers may exist only as an explicit opt-in. Privacy is the reason people will pick AutoBrowse over a cloud agent.
3. **Transparent, block by block.** Every automation is a visible list of blocks the user can read, edit, reorder, pause and run again. An autonomous agent is a non-goal: small models make mistakes, and visible blocks are how users catch and fix them.
4. **Small jobs for a small model.** Design for 3–8B models on a 16 GB laptop: one question at a time with a known set of answers, asked only when code cannot answer it, and checked by code when it can be. Never a chain of decisions. If it only works with a 70B model, it does not work for our users.
5. **One-click simple.** A non-developer must get from installer to a first successful run without a terminal or another app. This is the Atomic Chat lesson.
6. **Open and interoperable.** Speak OpenAI-compatible HTTP to any local server (Atomic Chat, Ollama, LM Studio, llama-server), use open formats (GGUF models, YAML recipes), keep the agent core independent of Electron.

## Workflows

### "What should we build next?"

1. Open `references/roadmap.md` and find the earliest milestone that is not ✅.
2. In it, pick the first unchecked item whose dependencies are done. Spikes (🔬) come before polish, because the roadmap is ordered risk-first.
3. Propose it as a task sized for one PR:
   - goal, and what is in and out of scope
   - packages or files likely touched (layout in `architecture.md`)
   - acceptance criteria derived from the milestone's **Done when**
   - how it will be checked: unit test, bench task, or a manual check the user can reproduce
4. If the user wants something from a later milestone, say what it depends on and what rework skipping ahead could cause, then do what they decide.

### Implementing a roadmap item

- Look in `architecture.md` for an ADR covering the area. Follow accepted ADRs. If the work contradicts one, update the ADR (status, date, reason) in the same change, or stop and ask the user.
- A change to agent behaviour (prompts, action schema, snapshot format, planner, verification) comes with a new or updated bench task. With small models, the bench success rate is the only honest signal; a demo that worked once proves little.
- The milestone's **Safety baseline** applies to every item in it, not only to the item that mentions it.
- When an item is finished, tick it in `roadmap.md` in the same commit or PR. When a milestone's **Done when** holds, mark it ✅ with the date and update the roadmap table in `README.md`.

### Changing the plan

Plans change, and the roadmap must follow rather than lag. When the user adds, drops or reorders work: edit `roadmap.md`, add a dated line to its Changelog, and keep the README roadmap table in sync. Use absolute dates (YYYY-MM-DD).

### Triaging a feature idea

Check the idea against the principles above and the non-goals in `vision.md`, then answer with one of: **fits** (which milestone), **fits later** (why not now), or **conflicts** (with which principle). For a conflict, suggest the closest version that fits.

Example: "solve CAPTCHAs automatically" conflicts with principle 1 and is a listed non-goal. The version that fits: the agent pauses, asks the user to solve it in the embedded browser, then continues.

## Conventions

- Status markers: ⬜ not started · 🟡 in progress · ✅ done · 🔬 spike or research · ⏸ parked
- Everything in the repository is written in English: code, comments, docs, UI strings, recipes, issues and PRs.
- Never put "Chrome" or "Atomic" in a product, package or feature name: they are trademarks of others. Mention them only descriptively ("works with Atomic Chat", "Chromium-based").
- The project is named **AutoBrowse**. Use `autobrowse` in lowercase for the CLI command, package names (`@autobrowse/agent`, …) and recipe files (`*.autobrowse.yaml`).
