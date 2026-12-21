# Spike C — local inference

**Date:** 2026-12-21 · **ADRs:** ADR-003, ADR-005 · **Verdict:** in progress

## Question

(a) Can we get schema-constrained JSON from the local servers people already run (Atomic Chat, Ollama, LM Studio, llama-server)? (b) Can node-llama-cpp run a GGUF model on the GPU inside an Electron `utilityProcess`, with grammar-constrained output?

## Done

- `packages/inference`: `OpenAICompatibleProvider` with presets for Atomic Chat (`localhost:1337`), Ollama (`localhost:11434`), LM Studio (`localhost:1234`) and llama-server (`localhost:8080`), and `detectLocalServers()`, which the app's panel uses.
- Structured output is requested as `json_schema`, then `json_object`, then plain text, and the provider remembers which mode the server accepted.
- `chatJson` parses forgiving JSON (code fences, text around the object) and gives the model one repair attempt with the validation error.
- `packages/agent` exports the decision schema as JSON Schema (`decisionJsonSchema()`).
- Unit tests run against a fake OpenAI-compatible server.

## Not done yet

- (a) has not been run against a real server: none was running on the development machine. Next step: start Atomic Chat, Ollama or LM Studio with a 3–8B instruct model and run the M1 agent loop on the bench.
- (b) needs a GGUF model download (several hundred MB to several GB), so it waits for a model choice. Plan: a `LlamaCppProvider` behind the same `LlmProvider` interface, running in a `utilityProcess`.
