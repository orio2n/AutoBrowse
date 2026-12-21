import { describe, expect, it } from 'vitest';
import { CATALOG } from './catalog';
import { assessFit, recommend } from './fit';

const GB = 1024 ** 3;
const laptopWithGpu = { ramBytes: 32 * GB, vramBytes: 8 * GB, gpu: 'cuda' };
const cpuOnly16 = { ramBytes: 16 * GB, vramBytes: 0, gpu: false as const };
const tiny8 = { ramBytes: 8 * GB, vramBytes: 0, gpu: false as const };

describe('assessFit', () => {
  it('puts a 2.5 GB model on an 8 GB GPU', () => {
    expect(assessFit(2.5 * GB, laptopWithGpu)).toBe('gpu');
  });
  it('falls back to CPU, then refuses what does not fit', () => {
    expect(assessFit(4.7 * GB, cpuOnly16)).toBe('cpu');
    expect(assessFit(8 * GB, tiny8)).toBe('too-large');
  });
});

describe('recommend', () => {
  it('picks the best catalog model that runs on the GPU', () => {
    expect(recommend(CATALOG.models, laptopWithGpu)?.id).toBe(CATALOG.models[0]!.id);
  });
  it('picks a small model for CPU-only machines', () => {
    const pick = recommend(CATALOG.models, cpuOnly16);
    expect(pick).toBeDefined();
    expect(pick!.sizeBytes).toBeLessThanOrEqual(2.6 * GB);
  });
});

describe('catalog', () => {
  it('lists single-file Q4 models with checksums', () => {
    expect(CATALOG.models.length).toBeGreaterThan(3);
    for (const model of CATALOG.models) {
      expect(model.file).toMatch(/\.gguf$/);
      expect(model.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(model.sizeBytes).toBeGreaterThan(100_000_000);
    }
  });
});
