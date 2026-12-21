import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type CDPSession } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CdpDriver } from './cdp-driver';
import type { CdpTransport } from './types';

/** Pixel-level access (for the Dexter mouse model) against a real headless Chrome. */

const PAGE = `<!doctype html><title>Pointer</title>
<style>body { margin: 0; height: 3000px; font: 16px sans-serif }</style>
<button id="danger" style="position:absolute;left:300px;top:100px;width:160px;height:40px"
  onclick="this.textContent = 'Clicked ' + (window.clicks = (window.clicks || 0) + 1)">Delete account</button>
<a href="https://example.org/" style="position:absolute;left:300px;top:200px">Elsewhere</a>
<div id="drag" style="position:absolute;left:100px;top:300px;width:40px;height:40px;background:#00c"></div>
<div style="position:absolute;left:0;top:600px;width:400px;height:200px;background:#f00"></div>
<script>
  addEventListener('dblclick', () => { window.dbl = (window.dbl || 0) + 1; });
  const drag = document.getElementById('drag');
  let grab = null;
  drag.addEventListener('mousedown', (e) => { grab = { dx: e.clientX - drag.offsetLeft, dy: e.clientY - drag.offsetTop }; });
  addEventListener('mousemove', (e) => {
    if (grab && e.buttons === 1) { drag.style.left = (e.clientX - grab.dx) + 'px'; drag.style.top = (e.clientY - grab.dy) + 'px'; }
  });
  addEventListener('mouseup', () => { grab = null; });
</script>`;

let server: Server;
let baseUrl = '';
let browser: Browser | undefined;
let session: CDPSession;
let driver: CdpDriver;

function toTransport(cdp: CDPSession): CdpTransport {
  const untyped = cdp as unknown as {
    send(method: string, params?: object): Promise<unknown>;
    on(event: string, listener: (params: unknown) => void): void;
    off(event: string, listener: (params: unknown) => void): void;
  };
  return {
    send: <T>(method: string, params?: Record<string, unknown>) =>
      untyped.send(method, params) as Promise<T>,
    on: (event, listener) => untyped.on(event, listener),
    off: (event, listener) => untyped.off(event, listener),
  };
}

const evaluate = async <T>(expression: string): Promise<T> => {
  const { result } = (await session.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })) as { result: { value: T } };
  return result.value;
};

/** Decode a JPEG in the page and read one pixel. */
const pixel = (jpeg: Uint8Array, x: number, y: number) =>
  evaluate<number[]>(`new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      resolve([image.width, image.height, ...context.getImageData(${x}, ${y}, 1, 1).data]);
    };
    image.src = 'data:image/jpeg;base64,${Buffer.from(jpeg).toString('base64')}';
  })`);

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch {
    browser = undefined;
    return;
  }
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  session = await page.context().newCDPSession(page);
  driver = new CdpDriver(toTransport(session));
});

afterAll(async () => {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
});

describe('CdpDriver as a pointer surface', () => {
  it('reports the viewport and captures exact-size frames of what is visible', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/`);
    expect(await driver.viewportSize()).toEqual({ width: 800, height: 600 });

    const top = await driver.captureJpeg({ x: 0, y: 0, w: 400, h: 300 }, 80);
    const [width, height, r, g] = await pixel(top, 150, 130);
    expect([width, height]).toEqual([400, 300]);
    expect(r! > 200 && g! > 200).toBe(true); // white: the red block is further down

    await evaluate('scrollTo(0, 500)');
    const scrolled = await driver.captureJpeg({ x: 0, y: 0, w: 400, h: 300 }, 80);
    const [, , r2, g2] = await pixel(scrolled, 150, 130);
    expect(r2! > 200 && g2! < 60).toBe(true); // red: the block is now in view
    await evaluate('scrollTo(0, 0)');
  });

  it('clicks, double-clicks, drags and scrolls with pointer states', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/`);
    await driver.pointer({ x: 380, y: 120, left: false, right: false });
    await driver.pointer({ x: 380, y: 120, left: true, right: false });
    await driver.pointer({ x: 380, y: 120, left: false, right: false });
    expect(await evaluate('document.getElementById("danger").textContent')).toBe('Clicked 1');

    await driver.pointer({ x: 380, y: 120, left: true, right: false });
    await driver.pointer({ x: 380, y: 120, left: false, right: false });
    expect(await evaluate('window.dbl')).toBe(1);

    await driver.pointer({ x: 120, y: 320, left: false, right: false });
    await driver.pointer({ x: 120, y: 320, left: true, right: false });
    for (let x = 140; x <= 320; x += 30) {
      await driver.pointer({ x, y: 330, left: true, right: false });
    }
    await driver.pointer({ x: 320, y: 330, left: false, right: false });
    const left = await evaluate<number>('document.getElementById("drag").offsetLeft');
    expect(left).toBe(300);

    await driver.pointer({ x: 200, y: 200, left: false, right: false, wheelLines: -3 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await evaluate<number>('scrollY')).toBeGreaterThan(50);
    await evaluate('scrollTo(0, 0)');
  });

  it('describes what is under a point, links included', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/`);
    expect(await driver.describePoint(380, 120)).toEqual({
      role: 'button',
      name: 'Delete account',
    });
    const link = await driver.describePoint(310, 205);
    expect(link).toMatchObject({ role: 'link', name: 'Elsewhere', href: 'https://example.org/' });
  });

  it('shows a pointer that neither catches clicks nor enters the snapshot', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/`);
    await driver.showCursor({ x: 380, y: 120 });
    expect(await evaluate('!!document.getElementById("__autobrowse_pointer")')).toBe(true);
    expect(await driver.describePoint(381, 121)).toMatchObject({ role: 'button' });
    const snapshot = await driver.snapshot();
    expect(snapshot.text).not.toMatch(/svg|autobrowse/i);
    await driver.showCursor(null);
    expect(await evaluate('!!document.getElementById("__autobrowse_pointer")')).toBe(false);
  });
});
