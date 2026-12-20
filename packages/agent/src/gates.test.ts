import { describe, expect, it } from 'vitest';
import { gateFor, isUrlAllowed } from './gates';

describe('isUrlAllowed', () => {
  it('allows everything when no allowlist is set', () => {
    expect(isUrlAllowed('https://anything.test', undefined)).toBe(true);
    expect(isUrlAllowed('https://anything.test', [])).toBe(true);
  });

  it('allows a domain and its subdomains only', () => {
    const allowed = ['example.com'];
    expect(isUrlAllowed('https://example.com/a', allowed)).toBe(true);
    expect(isUrlAllowed('https://shop.example.com', allowed)).toBe(true);
    expect(isUrlAllowed('https://notexample.com', allowed)).toBe(false);
    expect(isUrlAllowed('https://example.com.evil.test', allowed)).toBe(false);
    expect(isUrlAllowed('not a url', allowed)).toBe(false);
  });
});

describe('gateFor', () => {
  it('gates navigation outside the allowlist', () => {
    expect(
      gateFor({ type: 'navigate', url: 'https://evil.test' }, { allowedDomains: ['example.com'] })
        ?.kind,
    ).toBe('off-allowlist');
    expect(
      gateFor(
        { type: 'navigate', url: 'https://example.com' },
        { allowedDomains: ['example.com'] },
      ),
    ).toBeNull();
  });

  it('gates clicks on irreversible-looking labels, in English and French', () => {
    const click = { type: 'click', ref: 1 } as const;
    expect(gateFor(click, { target: { role: 'button', name: 'Place order' } })?.kind).toBe(
      'irreversible',
    );
    expect(gateFor(click, { target: { role: 'button', name: 'Supprimer le compte' } })?.kind).toBe(
      'irreversible',
    );
    expect(gateFor(click, { target: { role: 'link', name: 'Invoices' } })).toBeNull();
  });

  it('gates downloads', () => {
    expect(
      gateFor({ type: 'click', ref: 1 }, { target: { role: 'link', name: 'Download PDF' } })?.kind,
    ).toBe('download');
  });

  it('gates submits but not searches', () => {
    const typeAndSubmit = { type: 'type', ref: 1, text: 'x', submit: true } as const;
    expect(gateFor(typeAndSubmit, { target: { role: 'textbox', name: 'Email' } })?.kind).toBe(
      'submit',
    );
    expect(gateFor(typeAndSubmit, { target: { role: 'searchbox', name: 'Query' } })).toBeNull();
    expect(
      gateFor(typeAndSubmit, { target: { role: 'textbox', name: 'Search products' } }),
    ).toBeNull();
    expect(
      gateFor({ type: 'press', key: 'Enter' }, { target: { role: 'textbox', name: 'Comment' } })
        ?.kind,
    ).toBe('submit');
    expect(gateFor({ type: 'press', key: 'Tab' })).toBeNull();
  });
});
