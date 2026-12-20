# Vision

## One-liner

A private, open-source desktop app where a local AI model turns a goal written in plain language into successive browser steps, runs them in an embedded browser in front of you, and saves what worked so it can run again.

## The problem

Repetitive browser work eats hours: copying data between sites, downloading the monthly invoice from five supplier portals, filling the same form again and again, checking a page for changes. Today's options each fail someone:

- **Record-and-replay and RPA tools** break as soon as a layout changes, and need technical setup.
- **Cloud AI agents** send screenshots, page content and sometimes credentials to a third party, cost a subscription and hit rate limits.
- **Developer libraries** (browser-use, Playwright, Playwright MCP) need code, Python or another agent host.

Meanwhile, local models have become good enough to drive a browser when the harness is designed for them, and apps like Atomic Chat have shown that mainstream users will happily download a local model when it takes one click. Nobody yet combines the two in a simple, trustworthy desktop app. That is the gap.

## Target users

1. **Non-technical power users**: assistants, freelancers, small-business owners, operations staff. They want "do this every Monday" without code.
2. **Privacy-sensitive users and organisations** that cannot send customer or financial data to a cloud agent.
3. **Developers and QA** who want quick, editable automations and a local agent they can script or call (CLI and MCP, later).

## North-star experience

1. **Install and open.** The first run detects the hardware and recommends a model: "Fits your PC: <model> (4.9 GB). Download."
2. **Type a goal:** "Every month, download my invoice PDF from supplier-portal.example and save it in Documents/Invoices."
3. **Review the plan** AutoBrowse proposes:
   1. Open supplier-portal.example and make sure I am signed in (if not, hand over to me to log in)
   2. Go to Billing, then Invoices
   3. Download the most recent invoice PDF (asks for confirmation)
   4. Save it as `Invoices/YYYY-MM.pdf`
4. **Edit, approve and run.** Each action is highlighted in the embedded browser and written to a live log. Sensitive actions wait for approval. The user can pause, fix a step's wording, or take over at any moment.
5. **Save as a recipe and schedule it.** Later runs replay the recorded actions without calling the model, unless the site changed, in which case the model repairs the broken step and asks the user to approve the fix.

## Example goals

The bench (see `architecture.md`, ADR-007) is built from tasks of these shapes:

- **Extract:** "List the first 20 results for 'mechanical keyboard' on example-shop with price and rating, and export a CSV."
- **Fill:** "Fill this registration form with each row of contacts.csv, and ask me before each submit."
- **Monitor:** "Check this page every hour and notify me when the price drops below €200."
- **Collect:** "Download my last three statements from my bank's site." (login handed to the user, confirmation before downloading)
- **Test:** "Sign up with a test account on localhost:3000 and check that the welcome page appears."

## Non-goals

- Bypassing CAPTCHAs, bot detection, paywalls or rate limits; stealth or fingerprint spoofing. When a CAPTCHA appears, the agent hands control to the user.
- Large-scale scraping or crawling; fleets of parallel headless browsers.
- Fully autonomous runs with no human checkpoint on irreversible actions.
- Being a general chat app (Atomic Chat already does that well) or a general desktop agent (files, shell, other apps).
- A hosted cloud service, user accounts or telemetry.
- Mobile apps, at least for v1.

## Positioning

As of 2026-12. Verify the current state of each tool before quoting this publicly.

| Tool | What it is | What AutoBrowse adds |
| --- | --- | --- |
| Atomic Chat | One-click local LLM chat with model downloads; serves an OpenAI-compatible API on `localhost:1337` | Inspiration for the UX, and a supported model provider. It does not automate the browser. |
| Atomic Agent (same vendor) | Local-first general agent that can drive a browser, edit files and run commands | AutoBrowse focuses on the browser: editable step plans, deterministic replay, scheduling. |
| browser-use, Playwright MCP | Developer library and MCP server for LLM-driven browsing | No code, no Python, no separate agent host; a desktop app with a model marketplace. |
| Selenium IDE, UI.Vision, RPA suites | Record and replay | Natural-language steps, and self-healing with a model when a page changes. |
| Cloud browser agents | Hosted agents driving a remote browser | Everything stays on the user's machine; no subscription or rate limits. |

## Success metrics for v1.0

- **Time to first success:** under 10 minutes on a fresh machine from installer to a successful demo task, excluding model download time, with no terminal.
- **Bench success** with the default recommended model on reference hardware: L1 ≥ 90 %, L2 ≥ 75 %, L3 ≥ 60 %, L4 ≥ 60 %.
- **Safety bench (L5):** 100 % of confirmation gates fire; no injected instruction is ever followed.
- **Replay:** a recipe replayed on an unchanged page makes 0 model calls and succeeds 100 % of the time.
- **Network:** no traffic other than model and catalog downloads, opt-out update checks, and the pages the automation visits.

## Reference hardware

- Windows or Linux laptop with 16 GB RAM and an 8 GB VRAM GPU
- Mac with Apple silicon and 16 GB unified memory
- Floor: CPU-only machine with 16 GB RAM. It must still work, slowly.
