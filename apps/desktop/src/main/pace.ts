import type { Session } from 'electron';

/**
 * Keeps a run from opening the pages of one site faster than a pause the user chose, whatever
 * opens them: an address, a click, a form or a redirect by a script. A fixed pause, to put less
 * load on sites: it does not imitate a person (stealth is a non-goal).
 */
export class SitePace {
  /** When each site may be opened again, by host. */
  private readonly free = new Map<string, number>();

  /** Milliseconds to hold a page of `url` before asking the site for it. */
  reserve(url: string, pauseMs: number, now = Date.now()): number {
    const site = siteOf(url);
    if (!site || pauseMs <= 0) return 0;
    const at = Math.max(now, this.free.get(site) ?? 0);
    this.free.set(site, at + pauseMs);
    // A pause chosen before may have been longer than the one of now.
    return Math.min(at - now, pauseMs);
  }

  /** Apply it to every page a browser session opens. `pauseMs` is 0 when the user browses. */
  attach(session: Session, pauseMs: () => number): void {
    let last = -1;
    session.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*'], types: ['mainFrame'] },
      (details, callback) => {
        // The redirects of a page belong to it.
        const wait = details.id === last ? 0 : this.reserve(details.url, pauseMs());
        last = details.id;
        if (wait > 0) setTimeout(() => callback({}), wait);
        else callback({});
      },
    );
  }
}

/** The host without "www."; null for this PC, which needs no pause. */
function siteOf(url: string): string | null {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    return /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/.test(host) ? null : host;
  } catch {
    return null;
  }
}
