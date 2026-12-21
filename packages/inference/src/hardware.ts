import { cpus, totalmem } from 'node:os';

export interface HardwareInfo {
  ramBytes: number;
  cpuThreads: number;
  /** `cuda`, `metal`, `vulkan`, or `false` when no usable GPU backend was found. */
  gpu: string | false;
  gpuNames: string[];
  vramBytes: number;
}

/** What this machine can run. Probes the GPU through node-llama-cpp; never leaves the machine. */
export async function detectHardware(): Promise<HardwareInfo> {
  const base = { ramBytes: totalmem(), cpuThreads: cpus().length };
  try {
    const { getLlama } = await import('node-llama-cpp');
    const llama = await getLlama({ gpu: 'auto' });
    const [vram, gpuNames] = await Promise.all([llama.getVramState(), llama.getGpuDeviceNames()]);
    const info = { ...base, gpu: llama.gpu, gpuNames, vramBytes: llama.gpu ? vram.total : 0 };
    await llama.dispose();
    return info;
  } catch {
    return { ...base, gpu: false, gpuNames: [], vramBytes: 0 };
  }
}
