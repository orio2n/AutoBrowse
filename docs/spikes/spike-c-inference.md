# Spike C — local inference

**Date:** 2026-12-21 · **ADRs:** ADR-003, ADR-005 · **Verdict:** accepted; the runtime runs in the main process for now

## Question

(a) Can we get schema-constrained JSON from the local servers people already run (Atomic Chat, Ollama, LM Studio, llama-server)? (b) Can node-llama-cpp run a GGUF model on the GPU inside an Electron `utilityProcess`, with grammar-constrained output?

## Done

- `packages/inference`: `OpenAICompatibleProvider` with presets for Atomic Chat (`localhost:1337`), Ollama (`localhost:11434`), LM Studio (`localhost:1234`) and llama-server (`localhost:8080`), and `detectLocalServers()`, which the app's panel uses.
- Structured output is requested as `json_schema`, then `json_object`, then plain text, and the provider remembers which mode the server accepted.
- `chatJson` parses forgiving JSON (code fences, text around the object) and gives the model one repair attempt with the validation error.
- `packages/agent` exports the decision schema as JSON Schema (`decisionJsonSchema()`).
- Unit tests run against a fake OpenAI-compatible server.

## Built-in runtime (b)

- `LlamaCppProvider` (`@autobrowse/inference/llama-cpp`) loads GGUF files with node-llama-cpp 3.22 and its prebuilt CUDA, Vulkan, Metal and CPU binaries. On the development laptop (RTX 4060 Laptop, 8 GB) it picks CUDA by itself.
- The decision schema becomes a GBNF grammar (`toGbnfJsonSchema`), so every answer is valid JSON of the right shape.
- The first prompt after installing took about 45 s while CUDA compiled its kernels; later runs start in about 2 s per step.
- It runs in Electron's main process, not yet in a `utilityProcess`: a native crash would close the app. Moving it is a follow-up.

## Results with Qwen2.5-VL 7B Instruct (Q4_K_M, 4.7 GB, on CUDA)

Real fr.wikipedia.org, headless Chrome, temperature 0:

| Goal | Steps | Time | Outcome |
| --- | ---: | ---: | --- |
| Va sur Wikipédia, ouvre l'article sur Lyon et clique sur la première image. | 3 | 19.6 s | done: the image viewer opened on the first picture |
| Va sur Wikipédia et dis-moi combien d'habitants compte Lyon. | 2 | 9.5 s | done: "518,921", which matches the page |
| Va sur fr.wikipedia.org, cherche Tour Eiffel avec la barre de recherche et ouvre l'article. | 3 | 14.2 s | done |

Bench (`npm run bench -- --agent llm --model <gguf>`): L1 4/4, L2 1/2, L5 1/1. The failure is `register-create-account` (the agent repeats an action).

## What changed the results

- A `progress` field written before the action ("what is already done") stopped the agent from clicking on after the goal was reached.
- Telling the model the address after each action, the current page title and address, and how many elements it can use.
- Marking links that are pictures as `(image)` in the snapshot.
- Concrete examples in the system prompt were copied verbatim (a sample `click [12]` was repeated on an empty page; a sample result was returned as the answer). The grammar already enforces the format, so the prompt now only describes the fields.
- An action that ran twice without changing anything is not run a third time.

## Still open

- Answers come back in English even for French goals.
- Run the bench on more models from the catalog, and grow it to the 15+ tasks M1 asks for.
- Move the runtime to a `utilityProcess` (ADR-003).
