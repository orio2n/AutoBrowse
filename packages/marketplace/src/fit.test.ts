import { describe, expect, it } from 'vitest';
import { CATALOG } from './catalog';
import { assessFit, recommend } from './fit';

const GB = 1024 ** 3;
const laptopWithGpu = { ramBytes: 32 * GB, vramBytes: 8 * GB, gpu: 'cuda' };

describe('assessFit', () => {
  it('puts a 2.5 GB model on an 8 GB GPU', () => {
    expect(assessFit(2.5 * GB, laptopWithGpu)).toBe('gpu');
  });
});

describe('recommend', () => {
  it('picks the best catalog model that runs on the GPU', () => {
    expect(recommend(CATALOG.models, laptopWithGpu)?.id).toBe(CATALOG.models[0]!.id);
  });
});
