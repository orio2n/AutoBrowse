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
- **Navigation bar** with four sections: Browser, Models, Sessions and Automations (<kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>4</kbd>).
- **Sessions:** every goal you ran, with its steps, result, model and tokens; search, run again, save as automation, delete.
- **Automations:** saved goals with an optional start page; create, edit, rename, run and delete.
- **Getting started guide** in the Browser section, with the recommended model one click away and example goals.
- **Bench:** local fixture sites and tasks at levels L1, L2, L3 (mouse work) and L5 (prompt injection), for scripted reference runs and model runs.

[Unreleased]: https://github.com/orio2n/AutoBrowse/commits/main
