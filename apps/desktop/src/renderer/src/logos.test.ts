import { describe, expect, it } from 'vitest';
import { brandOf, logo, LOGO_IDS } from './logos';
import { SERVICES } from './services';

describe('logos', () => {
  it('has a file for every logo and every preset site', () => {
    for (const id of LOGO_IDS) expect(logo(id)?.src, id).toBeTruthy();
    for (const service of SERVICES) expect(logo(service.logo), service.name).toBeDefined();
  });

  it.each([
    ['Qwen2.5-VL-7B-Instruct-Q4_K_M.gguf', 'qwen'],
    ['Meta-Llama-3.1-8B-Instruct-GGUF', 'meta'],
    ['DeepSeek-R1-Distill-Qwen-7B', 'deepseek'],
    ['Groq', 'groq'],
    ['qwen2.5:7b · Ollama', 'qwen'],
    ['llama.cpp server', 'llamacpp'],
  ])('%s → %s', (name, id) => {
    expect(brandOf(name)).toBe(id);
  });

  it.each(['dolphin-2.9', 'My server'])('gives no logo to "%s"', (name) => {
    expect(brandOf(name)).toBeUndefined();
  });
});
