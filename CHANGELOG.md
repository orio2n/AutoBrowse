# Changelog

All notable changes to AutoBrowse are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions will follow [Semantic Versioning](https://semver.org/) from the first release.

## [Unreleased]

### Added

- **Agent loop:** a natural-language goal is carried out in the embedded browser, one schema-constrained action per turn (navigate, click, type, select, press, scroll, wait, extract, ask the user, done, fail), with a live log of every step and the model's reasoning.
- **Answers in your language:** the agent detects the language of the goal (English, French, Spanish, German, Italian, Portuguese) and answers in it.
- **Safety gates:** form submits, downloads, irreversible-looking clicks and navigation outside the allowed sites wait for **Allow once**; page content is always treated as data, never as instructions.
- **Built-in model runtime:** GGUF models run through llama.cpp (node-llama-cpp) with automatic GPU selection; when VRAM is short, fewer layers stay on the GPU instead of shrinking the context below one page.
- **Model marketplace:** hardware detection, a curated catalog with a "Recommended for your PC" pick, Hugging Face search, and resumable, checksum-verified downloads; local OpenAI-compatible servers (Ollama, LM Studio, Atomic Chat, llama-server) are detected too.
- **Mouse model (optional):** Dexter-1 0.8B by Steelman Labs takes `gesture` instructions for drags, sliders and canvases, inside the embedded browser only, with every press checked by the same gates as a click.
- **Plans:** a goal becomes a short plan of steps, each with what the page should show when it is done, and the sites it may visit. Choose **Plan, then run**, **Review the plan first** (edit, reorder, add or delete steps and sites) or **Run directly**. Each step runs on its own and is checked; a failed step asks **Retry**, **Skip** or **Stop**; **Pause** holds the run before its next action, and any step can be run again after rewording it. Sessions keep the plan and how each step ended.
- **Long pages:** the page snapshot keeps what is on screen when a page is too long for it, so scrolling shows the model new content.
- **Cookie banners refused automatically:** before each step, the browser presses the refuse button of a consent prompt (Instagram, Google, YouTube, Amazon, Reddit, OneTrust, Didomi, Cookiebot, Usercentrics…) and the step log says what it clicked. Clicking "Accept all" asks first; a goal that asks to accept cookies turns this off.
- **Secrets vault:** Settings → Secrets keeps passwords encrypted with the system's key store. A goal names one as `{{secret:name}}`: the model only sees the placeholder, the value is typed only on the secret's site, and any page that shows it is masked in prompts, the step log and Sessions.
- **Accounts:** save the login and password of a site (Instagram, LinkedIn, GitHub… or any other) and the browser signs in by itself when a goal reaches its sign-in form, or with **Sign in now**. Passwords are encrypted with the system's key store, typed only on their site and never shown to the model. A refused password is not tried twice; codes and CAPTCHAs are left to you. An account can ask you before each sign-in.
- **Models section in cards:** three tabs (On this PC, Local servers, Cloud) under the model in use. Adding a server takes an address as short as `localhost:8000`, with **Test connection**.
- **Replay without the model:** an automation repeats the recorded actions of a run that worked, without loading a model. If the page has changed, the model does that step only, and you choose whether to keep the correction. Information such as a price is read again on the page, never repeated. Risky actions still ask first.
- **One run per CSV row:** give an automation a CSV file and write its columns in goals as `{{column}}`. Each row keeps its status and result, a failed row does not stop the others, and the rows left can be run again. Files saved by Excel (semicolons, Windows-1252) work.
- **Export:** the results of an automation, row by row or run by run, to CSV or JSON.
- **Plan as it goes (experimental):** the agent lists what must be true at the end, then writes one step at a time from what the page shows.
- **Connectors, with folders first:** add a folder of your PC and name it in a goal (“Upload the images of the folder Holidays to my album”). The agent can list its files, read its text files and upload them to a site. It shows you the files and the site, and waits for your OK, before anything leaves your PC. It cannot change your files.
- **Asks when it does not know:** the agent asks with answers to pick from, and when it is stuck it says why and waits for what to do instead of ending the run. You can answer, or do it yourself in the browser and let it go on.
- **Steadier actions:** the agent turns a box on or off when the model writes "false" into it, comes back from addresses that do not exist, is told what each action changed, does not repeat an action that leads nowhere, and searches the whole of a long page.
- **Logos on cards:** sites, model families, servers and cloud providers show their logo; an unknown name keeps a coloured letter. The logos ship with the app, nothing is fetched.
- **Cloud providers and other servers (opt-in):** OpenAI, Anthropic, Google Gemini, Mistral, Groq, OpenRouter or any OpenAI-compatible address, with your key stored encrypted; each run says where its tokens went.
- **GPU or CPU** for built-in models (GPU by default). The chosen model now loads on the first goal (or with **Load now**) instead of at start-up, and **Unload** frees its memory.
- **Serve** button for models downloaded from the Hugging Face search.
- **Settings** section: theme (system, light, dark), interface language (English for now) and version information.
- **Navigation bar** with seven sections: Browser, Models, Sessions, Automations, Accounts, Connectors and Settings (<kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>7</kbd>).
- **Sessions:** every goal you ran, with its steps, result, model and tokens; search, run again, save as automation, delete.
- **Automations as workflows:** a visual builder, like Zapier: a trigger (by hand, every day at chosen times and days, every few hours or minutes, or once) and a chain of blocks (run a goal with its saved plan, a new plan or directly; wait; only continue if the previous run succeeded, failed or answered with some text; notify me). `{{previous}}`, `{{today}}` and `{{now}}` fill goals and messages. A scheduler runs them one at a time, catches up a run missed while the app was closed (if allowed, up to 12 hours), and keeps running from the tray when the window is closed; notifications tell when a scheduled run ends or waits for an OK. Older automations become one-block workflows.
- **Getting started guide** in the Browser section, with the recommended model one click away and example goals.
- **Bench:** local fixture sites and tasks at levels L1 to L5 (one action, several actions, mouse work, cookie banners, safety), for scripted reference runs and model runs; `--repeat N` measures a success rate and `--plan` runs tasks through plans.

### Changed

- **Run directly** is now the default way to run a goal: plans did worse in our measurements.

### Fixed

- The agent no longer ticks "I am human" boxes: it stops and lets you do it.
- An English goal is no longer sometimes answered in French.
- No more File / Edit / View menu bar on Windows and Linux.
- The agent no longer opens the Lyon article for a vague goal such as "open wiki": the model was copying the prompt's example address, which is now neutral.

- A modal dialog (such as a cookie prompt) now comes first in the page snapshot, and long option lists are cut short, so a long page can no longer hide the dialog from the model.
- A click or typing aimed at an element covered by a dialog or a fixed banner no longer lands on the cover: the agent is told what covers it ("covered by a dialog (…): answer or close it first").
- Choosing an option of a native drop-down list works when the model names the option instead of the list, for `select` and for `click`.

[Unreleased]: https://github.com/orio2n/AutoBrowse/commits/main
