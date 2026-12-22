import { isValidSecretName, type AgentSecret } from '@autobrowse/agent';
import type { SecretInput, SecretView } from '../shared/ipc';
import { readJson, writeJson } from './store';
import type { EncryptedStore } from './vault';

interface SecretMeta {
  name: string;
  site?: string;
  createdAt: string;
  updatedAt: string;
}

/** "https://www.instagram.com/accounts" → "instagram.com". Empty stays empty. */
export function normalizeSite(input: string): string {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return '';
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`)
      .hostname;
  } catch {
    throw new Error(`"${input}" is not a site address`);
  }
  host = host.replace(/^www\./, '');
  if (!/^[a-z0-9.-]+$/.test(host) || (!host.includes('.') && host !== 'localhost')) {
    throw new Error(`"${input}" is not a site address`);
  }
  return host;
}

/**
 * The secrets vault (M5): names and sites in `secrets.json`, values encrypted with the OS key
 * store in their own file. The UI can list, add, replace and delete, but never read a value back;
 * only a run receives them, inside the main process.
 */
export class SecretVault {
  private metas: SecretMeta[];
  private listeners = new Set<(secrets: SecretView[]) => void>();

  constructor(
    private readonly file: string,
    private readonly values: EncryptedStore,
  ) {
    this.metas = readJson<SecretMeta[]>(file, []).filter((m) => values.has(m.name));
  }

  available(): boolean {
    return this.values.available();
  }

  list(): SecretView[] {
    return this.metas.map((m) => ({
      name: m.name,
      ...(m.site ? { site: m.site } : {}),
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    }));
  }

  save(input: SecretInput): SecretView[] {
    const name = input.name.trim();
    if (!isValidSecretName(name)) {
      throw new Error(
        'Use letters, digits, dots, dashes or underscores for the name (40 at most).',
      );
    }
    const site = normalizeSite(input.site ?? '');
    const existing = this.metas.find((m) => m.name === name);
    if (!existing && !input.value) throw new Error('Type the value to keep.');
    if (input.value) this.values.set(name, input.value);
    const now = new Date().toISOString();
    if (existing) {
      existing.updatedAt = now;
      if (site) existing.site = site;
      else delete existing.site;
    } else {
      this.metas.push({ name, ...(site ? { site } : {}), createdAt: now, updatedAt: now });
    }
    this.metas.sort((a, b) => a.name.localeCompare(b.name));
    this.persist();
    return this.list();
  }

  delete(name: string): SecretView[] {
    this.metas = this.metas.filter((m) => m.name !== name);
    this.values.delete(name);
    this.persist();
    return this.list();
  }

  /** Every secret with its value, for one run. Main process only. */
  reveal(): AgentSecret[] {
    const secrets: AgentSecret[] = [];
    for (const meta of this.metas) {
      const value = this.values.get(meta.name);
      if (value)
        secrets.push({ name: meta.name, value, ...(meta.site ? { site: meta.site } : {}) });
    }
    return secrets;
  }

  onChange(listener: (secrets: SecretView[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private persist(): void {
    writeJson(this.file, this.metas);
    const list = this.list();
    for (const listener of this.listeners) listener(list);
  }
}
