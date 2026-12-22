import { safeStorage } from 'electron';
import { readJson, writeJson } from './store';

/**
 * Values encrypted with the operating system's key store (DPAPI on Windows, the Keychain on
 * macOS, the Secret Service on Linux) through Electron's `safeStorage`, kept in a JSON file of
 * base64 blobs. Only the main process can decrypt them; the UI never receives a value back.
 */
export class EncryptedStore {
  private entries: Record<string, string>;

  constructor(private readonly file: string) {
    this.entries = readJson<Record<string, string>>(file, {});
  }

  /** Whether this system can encrypt. Without it, nothing is stored. */
  available(): boolean {
    return safeStorage.isEncryptionAvailable();
  }

  set(key: string, value: string): void {
    if (!this.available()) {
      throw new Error(
        'This system offers no encrypted storage, so AutoBrowse cannot keep this value safely.',
      );
    }
    this.entries[key] = safeStorage.encryptString(value).toString('base64');
    writeJson(this.file, this.entries);
  }

  get(key: string): string | undefined {
    const blob = this.entries[key];
    if (!blob) return undefined;
    try {
      return safeStorage.decryptString(Buffer.from(blob, 'base64'));
    } catch {
      // Encrypted by another user account or machine: unreadable here.
      return undefined;
    }
  }

  has(key: string): boolean {
    return key in this.entries;
  }

  delete(key: string): void {
    if (!(key in this.entries)) return;
    delete this.entries[key];
    writeJson(this.file, this.entries);
  }

  keys(): string[] {
    return Object.keys(this.entries);
  }
}
