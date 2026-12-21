/** Will a model run well here? Rough, deliberately conservative estimates. */

export interface MachineMemory {
  ramBytes: number;
  vramBytes: number;
  gpu: string | false;
}

export type Fit = 'gpu' | 'cpu' | 'too-large';

const GB = 1024 ** 3;

/** Weights plus room for an 8k context and runtime buffers. */
export function estimatedMemoryBytes(fileSizeBytes: number): number {
  return Math.round(fileSizeBytes * 1.1 + 1 * GB);
}

export function assessFit(fileSizeBytes: number, machine: MachineMemory): Fit {
  const need = estimatedMemoryBytes(fileSizeBytes);
  if (machine.gpu && machine.vramBytes >= need) return 'gpu';
  // Leave room for the system, the app and the browser it drives.
  if (machine.ramBytes * 0.6 >= need) return 'cpu';
  return 'too-large';
}

/**
 * The first model, in catalog order (best first), that runs on the GPU; otherwise the first that
 * runs on the CPU among the small ones, since large models on CPU are too slow to be pleasant.
 */
export function recommend<T extends { id: string; sizeBytes: number }>(
  models: readonly T[],
  machine: MachineMemory,
): T | undefined {
  const onGpu = models.find((m) => assessFit(m.sizeBytes, machine) === 'gpu');
  if (onGpu) return onGpu;
  return models.find((m) => assessFit(m.sizeBytes, machine) === 'cpu' && m.sizeBytes <= 2.6 * GB);
}
