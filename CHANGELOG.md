# Changelog

All notable changes to AutoBrowse are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions will follow [Semantic Versioning](https://semver.org/) from the first release.

## [Unreleased]

### Added

- **Automations from a sentence:** say what you want ("Every weekday at 8:30, check the price of the lamp on shop.example/lamp and tell me when it is under 30 €") and the model turns it into blocks and a schedule. Nothing is saved nor run before you have checked them; the editor lists what the model may have made up. Four examples to start from.
- **Demo page:** a small lamp shop built into the app, served on this PC only (`http://demo.localhost:47822/`). **Try the demo**, first among the examples, is ready to run there: it reads a price, compares it, fills in a form and waits for your OK before sending it. The start page of the browser links to it too.
- **Website:** a landing page for GitHub Pages (`docs/index.html`), published by the Website workflow when it or its images change on `main`.
- **Record a task:** press **Record**, do the task yourself in the browser, then **Stop**: your clicks and what you typed become blocks, saved and ready to run again, with no model. Passwords and card numbers are never recorded; signing in and cookie banners are left out, because a run deals with them by itself. The editor says what was left out.
- **Click "Only if it is there":** for a pop-up to close or a "Log in" link, the automation goes on when it is missing.
- **Blocks with one small job each:** **Open a page**, **Fill in fields**, **Click**, **Get information**, **Check the page** and **Summarize**. Controls are named in your words, found by their label or by the model, and remembered. Values are copied word for word: what is not on the page is left empty, never made up.
- **Values between blocks:** `{{price}}` in the next blocks, one column per value in the results and the exports. **Only continue if** compares numbers (below, above), however the site writes them.
- **Save and run** in the editor, to watch an automation once.
- **Agent loop:** a natural-language goal is carried out in the embedded browser, one schema-constrained action per turn (navigate, click, type, select, press, scroll, wait, extract, ask the user, done, fail), with a live log of every step and the model's reasoning.
- **Answers in your language:** the agent detects the language of the goal (English, French, Spanish, German, Italian, Portuguese) and answers in it.
- **Safety gates:** form submits, downloads, irreversible-looking clicks and navigation outside the allowed sites wait for **Allow once**; page content is always treated as data, never as instructions.
- **Built-in model runtime:** GGUF models run through llama.cpp (node-llama-cpp) with automatic GPU selection; when VRAM is short, fewer layers stay on the GPU instead of shrinking the context below one page.
- **Model marketplace:** hardware detection, a curated catalog with a "Recommended for your PC" pick, Hugging Face search, and resumable, checksum-verified downloads.
- **Mouse model (optional):** Dexter-1 0.8B by Steelman Labs takes `gesture` instructions for drags, sliders and canvases, inside the embedded browser only, with every press checked by the same gates as a click.
- **Plans:** a goal becomes a short plan of steps, each with what the page should show when it is done, and the sites it may visit. Choose **Plan, then run**, **Review the plan first** (edit, reorder, add or delete steps and sites) or **Run directly**. Each step runs on its own and is checked; a failed step asks **Retry**, **Skip** or **Stop**; **Pause** holds the run before its next action, and any step can be run again after rewording it. Sessions keep the plan and how each step ended.
- **Long pages:** the page snapshot keeps what is on screen when a page is too long for it, so scrolling shows the model new content.
- **Cookie banners refused automatically:** before each step, the browser presses the refuse button of a consent prompt (Instagram, Google, YouTube, Amazon, Reddit, OneTrust, Didomi, Cookiebot, Usercentrics…) and the step log says what it clicked. Clicking "Accept all" asks first; a goal that asks to accept cookies turns this off.
- **Secrets vault:** Settings → Secrets keeps passwords encrypted with the system's key store. A goal names one as `{{secret:name}}`: the model only sees the placeholder, the value is typed only on the secret's site, and any page that shows it is masked in prompts, the step log and Sessions.
- **Accounts:** save the login and password of a site (Instagram, LinkedIn, GitHub… or any other) and the browser signs in by itself when a goal reaches its sign-in form, or with **Sign in now**. Passwords are encrypted with the system's key store, typed only on their site and never shown to the model. A refused password is not tried twice; codes and CAPTCHAs are left to you. An account can ask you before each sign-in.
- **Models section in cards:** three tabs (On this PC, Local servers, Cloud) under the model in use. Adding a server takes an address as short as `localhost:8000`, with **Test connection**; the compatible engines (vLLM, llama.cpp, Ollama, LM Studio, SGLang, LocalAI) link to their install and serving instructions.
- **Replay without the model:** an automation repeats the recorded actions of a run that worked, without loading a model. If the page has changed, the model does that step only, and you choose whether to keep the correction. Information such as a price is read again on the page, never repeated. Risky actions still ask first.
- **One run per CSV row:** give an automation a CSV file and write its columns in goals as `{{column}}`. Each row keeps its status and result, a failed row does not stop the others, and the rows left can be run again. Files saved by Excel (semicolons, Windows-1252) work.
- **Pace and limits:** runs leave a pause between two pages of one site (2 s) and between two rows of a CSV file (5 s), both set in Settings. When a site answers that it gets too many requests, the run waits as long as it asks (up to 2 minutes), tries once more, then stops and says why; the rows left are kept for later.
- **Home button** in the browser bar: leaves the website for the start page.
- **Export:** the results of an automation, row by row or run by run, to CSV or JSON.
- **Plan as it goes (experimental):** the agent lists what must be true at the end, then writes one step at a time from what the page shows.
- **Connectors, with folders first:** add a folder of your PC and name it in a goal (“Upload the images of the folder Holidays to my album”). You choose it while seeing its subfolders, its files and small pictures of them. The agent can list its files, read its text files and upload them to a site. It shows you the files and the site, and waits for your OK, before anything leaves your PC. It cannot change your files.
- **Use it from Claude Code (MCP):** turn it on in **Connectors**, copy the command, and Claude Code can run goals and automations here, follow them, answer the agent's questions and save new automations, also from a CSV. Works with any app that speaks MCP over HTTP. Off by default, on this PC only, with an access key; risky actions still wait for your OK in the AutoBrowse window.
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

- **Sign-in pages:** when a site asks to sign in, the browser finds its login and password form and uses your saved account. Without one, or if it fails, the agent asks you to sign in in the browser, then goes on to the page it was heading for.
- **Sees more of the page:** buttons that sites build without marking them as such, icons without a label, frames of the same site and scrolling panels.

### Changed

- **Automations is the home of the app.** The goal box is still in the Browser section, folded under **Let the agent improvise** and marked experimental: small models are better at small jobs than at finding their own way. Sections are now in this order: Automations, Browser, Sessions, Models, Accounts, Connectors, Settings (<kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>7</kbd>).
- An automation made of blocks is one session, with what each block did and found.
- **No more loops:** an address that leads back to the same page, a question you already answered or a button that does nothing is no longer offered to the model, and going round in circles stops the run and asks you.
- "Do not publish", "do not send" and the like are now enforced: the agent cannot press that button. "One gif" sends a single file.
- **Run directly** is now the default way to run a goal: plans did worse in our measurements.

### Fixed

- Choosing a model right after the app opened could end in "No model is ready" while it was loading.
- On TikTok's phone-number page, the agent no longer types your login into the phone field and then says that your password was refused.
- The agent no longer ticks "I am human" boxes: it stops and lets you do it.
- An English goal is no longer sometimes answered in French.
- No more File / Edit / View menu bar on Windows and Linux.
- The agent no longer opens the Lyon article for a vague goal such as "open wiki": the model was copying the prompt's example address, which is now neutral.

- A modal dialog (such as a cookie prompt) now comes first in the page snapshot, and long option lists are cut short, so a long page can no longer hide the dialog from the model.
- A click or typing aimed at an element covered by a dialog or a fixed banner no longer lands on the cover: the agent is told what covers it ("covered by a dialog (…): answer or close it first").
- Choosing an option of a native drop-down list works when the model names the option instead of the list, for `select` and for `click`.

[Unreleased]: https://github.com/orio2n/AutoBrowse/commits/main
