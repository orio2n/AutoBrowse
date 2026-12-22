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
- **Cookie banners refused automatically:** before each step, the browser presses the refuse button of a consent prompt (Instagram, Google, YouTube, Amazon, Reddit, OneTrust, Didomi, Cookiebot, Usercentrics…) and the step log says what it clicked. Clicking "Accept all" asks first; a goal that asks to accept cookies turns this off.
- **Secrets vault:** Settings → Secrets keeps passwords encrypted with the system's key store. A goal names one as `{{secret:name}}`: the model only sees the placeholder, the value is typed only on the secret's site, and any page that shows it is masked in prompts, the step log and Sessions.
- **Cloud providers and other servers (opt-in):** OpenAI, Anthropic, Google Gemini, Mistral, Groq, OpenRouter or any OpenAI-compatible address, with your key stored encrypted; each run says where its tokens went.
- **GPU or CPU** for built-in models (GPU by default). The chosen model now loads on the first goal (or with **Load now**) instead of at start-up, and **Unload** frees its memory.
- **Serve** button for models downloaded from the Hugging Face search.
- **Settings** section: theme (system, light, dark), interface language (English for now) and version information.
- **Navigation bar** with five sections: Browser, Models, Sessions, Automations and Settings (<kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>5</kbd>).
- **Sessions:** every goal you ran, with its steps, result, model and tokens; search, run again, save as automation, delete.
- **Automations:** saved goals with an optional start page; create, edit, rename, run and delete.
- **Getting started guide** in the Browser section, with the recommended model one click away and example goals.
- **Bench:** local fixture sites and tasks at levels L1, L2, L3 (mouse work), L4 (cookie banners) and L5 (prompt injection), for scripted reference runs and model runs.

### Fixed

- No more File / Edit / View menu bar on Windows and Linux.
- The agent no longer opens the Lyon article for a vague goal such as "open wiki": the prompt's example address was made neutral and the model is told not to add topics the goal does not mention.

- A modal dialog (such as a cookie prompt) now comes first in the page snapshot, and long option lists are cut short, so a long page can no longer hide the dialog from the model.
- A click or typing aimed at an element covered by a dialog or a fixed banner no longer lands on the cover: the agent is told what covers it ("covered by a dialog (…): answer or close it first").
- Choosing an option of a native drop-down list works when the model names the option instead of the list, for `select` and for `click`.

[Unreleased]: https://github.com/orio2n/AutoBrowse/commits/main
