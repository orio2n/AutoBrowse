import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccountVault } from './accounts';

let dir = '';
let file = '';
let passwords: Map<string, string>;
const open = () =>
  new AccountVault(file, {
    available: () => true,
    get: (key) => passwords.get(key),
    set: (key, value) => void passwords.set(key, value),
    has: (key) => passwords.has(key),
    delete: (key) => void passwords.delete(key),
  });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'autobrowse-accounts-'));
  file = join(dir, 'accounts.json');
  passwords = new Map();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const input = { site: 'https://www.instagram.com', username: ' ada ', password: ' s3cret value ' };

describe('AccountVault', () => {
  it('keeps passwords out of the list and out of accounts.json', () => {
    const vault = open();
    const list = vault.save(input);
    expect(list).toMatchObject([
      { label: 'instagram.com', site: 'instagram.com', username: 'ada', askFirst: false },
    ]);
    expect(JSON.stringify(list) + readFileSync(file, 'utf-8')).not.toContain('s3cret');
    expect(open().reveal()[0]).toMatchObject({ username: 'ada', password: ' s3cret value ' });
  });

  it('keeps the password on an edit, but not for another site', () => {
    const vault = open();
    const id = vault.save(input)[0]!.id;
    vault.save({ id, site: 'instagram.com', username: 'grace', askFirst: true });
    expect(vault.reveal()).toMatchObject([{ username: 'grace', askFirst: true }]);
    expect(vault.reveal()[0]!.password).toBe(input.password);
    expect(() => vault.save({ id, site: 'evil.example', username: 'grace' })).toThrow(/again/);
  });

  it('takes the sign-in page from the address, and refuses one on another site', () => {
    const vault = open();
    expect(vault.save({ ...input, site: 'club.example/login' })[0]).toMatchObject({
      site: 'club.example',
      loginUrl: 'https://club.example/login',
    });
    expect(() => vault.save({ ...input, loginUrl: 'https://evil.example/login' })).toThrow(
      /not on instagram.com/,
    );
    expect(() => vault.save({ ...input, loginUrl: 'javascript://instagram.com/x' })).toThrow();
  });
});
