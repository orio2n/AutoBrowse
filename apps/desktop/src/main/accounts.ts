import { randomUUID } from 'node:crypto';
import {
  isUrlAllowed,
  RunAccounts,
  type AccountSignInStatus,
  type AgentAccount,
} from '@autobrowse/agent';
import type { AccountInput, AccountView } from '../shared/ipc';
import { normalizeSite } from './secrets';
import { readJson, writeJson } from './store';
import type { EncryptedStore } from './vault';

type AccountMeta = AccountView;

/** An address typed by the user, with https:// added when it has no scheme. */
function readAddress(input: string): URL | undefined {
  try {
    const text = input.trim();
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The user's accounts (ADR-014): site, login and options in `accounts.json`, passwords encrypted
 * with the OS key store in their own file. The UI never reads a password back; only a sign-in
 * receives it, inside the main process.
 */
export class AccountVault {
  private metas: AccountMeta[];
  private listeners = new Set<(accounts: AccountView[]) => void>();

  constructor(
    private readonly file: string,
    private readonly passwords: Pick<
      EncryptedStore,
      'available' | 'get' | 'set' | 'has' | 'delete'
    >,
  ) {
    this.metas = readJson<AccountMeta[]>(file, []).filter((m) => passwords.has(m.id));
  }

  available(): boolean {
    return this.passwords.available();
  }

  list(): AccountView[] {
    return this.metas.map((m) => ({ ...m }));
  }

  save(input: AccountInput): AccountView[] {
    const existing = input.id ? this.metas.find((m) => m.id === input.id) : undefined;
    if (input.id && !existing) throw new Error('This account no longer exists');
    const site = normalizeSite(input.site);
    if (!site) throw new Error('Type the address of the site, for example instagram.com');
    const username = input.username.trim();
    if (!username) throw new Error('Type the login: your user name, email or phone number');
    if (!existing && !input.password) throw new Error('Type the password');

    // "https://club.example/login" typed as the site is also where to sign in.
    const typed = readAddress(input.site);
    const hasPlace = typed && (typed.pathname !== '/' || typed.port !== '');
    const address = input.loginUrl?.trim()
      ? readAddress(input.loginUrl)
      : hasPlace
        ? typed
        : undefined;
    if (input.loginUrl?.trim() && !address) {
      throw new Error(`"${input.loginUrl}" is not a valid address`);
    }
    if (address && !isUrlAllowed(address.href, [site])) {
      throw new Error(`The sign-in page is not on ${site}. Use the site where you type the login.`);
    }

    // A password belongs to its site: moving an account elsewhere needs the password again.
    if (existing && existing.site !== site && !input.password) {
      throw new Error('Type the password again to use this account on another site');
    }
    const now = new Date().toISOString();
    const id = existing?.id ?? randomUUID();
    if (input.password) this.passwords.set(id, input.password);
    const meta: AccountMeta = {
      id,
      label: input.label?.trim() || site,
      site,
      username,
      ...(address ? { loginUrl: address.href } : {}),
      askFirst: input.askFirst === true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      // New details have not been tried yet.
      ...(existing?.lastSignIn && !input.password && existing.username === username
        ? { lastSignIn: existing.lastSignIn }
        : {}),
    };
    this.metas = existing
      ? this.metas.map((m) => (m.id === id ? meta : m))
      : [...this.metas, meta].sort((a, b) => a.label.localeCompare(b.label));
    this.persist();
    return this.list();
  }

  delete(id: string): AccountView[] {
    this.metas = this.metas.filter((m) => m.id !== id);
    this.passwords.delete(id);
    this.persist();
    return this.list();
  }

  /** Every account with its password. Main process only. */
  reveal(): AgentAccount[] {
    return this.metas.flatMap((m) => {
      const password = this.passwords.get(m.id);
      if (!password) return [];
      const { id, label, site, username, loginUrl, askFirst } = m;
      return [{ id, label, site, username, password, askFirst, ...(loginUrl ? { loginUrl } : {}) }];
    });
  }

  /** The accounts for one run; how each sign-in went is remembered on its card. */
  forRun(): RunAccounts {
    return new RunAccounts(this.reveal(), (id, status) => this.record(id, status));
  }

  record(id: string, status: AccountSignInStatus): void {
    const meta = this.metas.find((m) => m.id === id);
    if (!meta || status === 'refused') return;
    meta.lastSignIn = { at: new Date().toISOString(), status };
    this.persist();
  }

  onChange(listener: (accounts: AccountView[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private persist(): void {
    writeJson(this.file, this.metas);
    const list = this.list();
    for (const listener of this.listeners) listener(list);
  }
}
