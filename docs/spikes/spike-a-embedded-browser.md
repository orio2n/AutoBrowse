# Spike A — embedded browser control

**Date:** 2026-12-21 · **ADRs:** ADR-001, ADR-002 · **Verdict:** accepted

## Question

Can an Electron app embed a browser view in its own profile and drive it reliably over the Chrome DevTools Protocol: navigate, click an element by ref, type, read URL and title?

## What was built

- `apps/desktop`: a `BaseWindow` holding the React UI and an automation `WebContentsView` in the persistent partition `persist:automation`, separate from the user's everyday Chrome profile.
- `packages/browser`: `CdpDriver`, which implements `BrowserDriver` over any CDP transport. In the app the transport is Electron's `webContents.debugger`; in tests and the bench it is a Playwright `CDPSession` on the locally installed Chrome.
- Clicks go through `Input.dispatchMouseEvent` at the element's centre (real mouse events), typing through `Input.insertText` after selecting the current value, so frameworks such as React see genuine input events. Native drop-down lists use the prototype `value` setter plus `input` and `change` events for the same reason.
- The target is outlined with `Overlay.highlightNode` before every action.

## Results

- Integration tests on real Chrome: navigate, type and submit, replace a value, follow a link, choose an option, tick a checkbox, wait for late text, highlight. All pass.
- End-to-end smoke test (`npm run e2e -w @autobrowse/desktop`): the built app opens a page from the address bar, runs `submit <ref> cats` without a gate, and holds `click <ref>` on a "Delete account" button until "Allow once" is pressed.

## Gotchas

- A `WebContentsView` that has never loaded a page has no renderer, and CDP commands sent to it never get an answer. The view now opens on a small start page.
- Playwright's Electron launcher hung with this app (ESM main process, `BaseWindow` + `WebContentsView`). The smoke test starts Electron with `--remote-debugging-port=0` and connects with `chromium.connectOverCDP` instead.
- Pages in the automation partition do not appear in Playwright's CDP contexts, so the smoke test reads the page through the UI's snapshot panel. That is enough for now.
- Electron's default user agent names Electron and the app; the automation session sends a standard Chrome user agent instead (ADR-002), and nothing else is disguised.
- Permission requests (camera, microphone, location, notifications) from automated pages are denied.

## Decision

Keep Electron's `webContents.debugger` as the only CDP client in the app (no puppeteer-core or playwright-core at runtime). ADR-001 and ADR-002 are accepted.
