# Vision

## One-liner

A simple, private portal for creating web automations on your own computer: say what you want in a sentence, a small local model turns it into blocks you can read and edit, then you run, save or schedule them.

## What we ask of the model

**Decided 2026-12-23.** AutoBrowse is not an autonomous agent. Small models get lost when they improvise 20 steps; they are good at small jobs with a clear end. So each block gives them one:

| The model does | The code does |
| --- | --- |
| understand a simple page: which control is "Email"? | open pages, type, click, wait, scroll |
| match known values to the fields of a form | keep the order of the blocks, pass values along |
| answer a yes-or-no question about the page | compare numbers, decide whether to go on |
| copy a piece of information, word for word | check that it really is on the page |
| sum up a short text | schedule, repeat per row, notify, export |
| turn a sentence into blocks, once, for the user to check | point out what the model may have made up |

The test for any feature: does it need the model to decide what to do next, several times in a row? Then it is a block too big: split it, or let the user or the code decide. A free goal ("let the agent improvise") stays available, marked experimental, and is never the default.

## The problem

Repetitive browser work eats hours: copying data between sites, downloading the monthly invoice from five supplier portals, filling the same form again and again, checking a page for changes. Today's options each fail someone:

- **Record-and-replay and RPA tools** break as soon as a layout changes, and need technical setup.
- **Cloud AI agents** send screenshots, page content and sometimes credentials to a third party, cost a subscription and hit rate limits.
- **Developer libraries** (browser-use, Playwright, Playwright MCP) need code, Python or another agent host.

Meanwhile, local models have become good enough to drive a browser when the harness is designed for them, and apps like Atomic Chat have shown that mainstream users will happily download a local model when it takes one click. Good enough does not mean autonomous: on our bench, a 7B model that finds its own way finishes fewer than half of the tasks that take several actions (15 of 35 runs). In a first pass, the same model answered nearly all precise questions about a page correctly (one run per question: the bench for blocks has yet to confirm it). Nobody yet builds a simple, trustworthy desktop app on that difference. That is the gap.

## Target users

1. **Non-technical power users**: assistants, freelancers, small-business owners, operations staff. They want "do this every Monday" without code.
2. **Privacy-sensitive users and organisations** that cannot send customer or financial data to a cloud agent.
3. **Developers and QA** who want quick, editable automations and a local agent they can script or call (CLI and MCP, later).

## North-star experience

1. **Install and open.** The first run detects the hardware and recommends a model: "Fits your PC: <model> (4.9 GB). Download."
2. **Say what to automate:** "Every weekday at 8:30, check the price of the lamp on shop.example/lamp and tell me when it is under 30 €."
3. **Check the blocks** AutoBrowse proposes, and what it is not sure of:
   1. *When:* at 08:30, Monday to Friday
   2. *Open a page:* shop.example/lamp
   3. *Get information:* `price`
   4. *Only continue if* `price` is below 30
   5. *Notify me:* "The lamp now costs {{price}}"
4. **Save and run it once.** Each action is highlighted in the embedded browser and written to a live log. Sensitive actions wait for approval. The user can pause, reword a block, or take over at any moment.
5. **Let it run.** By hand, on its schedule, or once per row of a CSV file. The controls the model found are remembered, so later runs ask it less. Results go to a notification or a table to export.

## Example goals

The bench (see `architecture.md`, ADR-007) is built from tasks of these shapes:

- **Extract:** "For each address of shops.csv, get the phone number and the opening hours, and export a CSV."
- **Fill:** "Fill this registration form with each row of contacts.csv, and ask me before each submit."
- **Monitor:** "Check this page every hour and notify me when the price drops below €200."
- **Summarize:** "Every morning, sum up the front page of my trade journal."
- **Collect:** "Download my last three statements from my bank's site." (login handed to the user, confirmation before downloading)
- **Test:** "Sign up with a test account on localhost:3000 and check that the welcome page appears."

## Non-goals

- Bypassing CAPTCHAs, bot detection, paywalls or rate limits; stealth or fingerprint spoofing. When a CAPTCHA appears, the agent hands control to the user.
- Large-scale scraping or crawling; fleets of parallel headless browsers.
- An autonomous agent that is given a mission and finds its own way. The free goal mode is an experiment, not where the product goes.
- Fully autonomous runs with no human checkpoint on irreversible actions.
- Being a general chat app (Atomic Chat already does that well) or a general desktop agent (files, shell, other apps).
- A hosted cloud service, user accounts or telemetry.
- Mobile apps, at least for v1.

## Positioning

As of 2026-12. Verify the current state of each tool before quoting this publicly.

| Tool | What it is | What AutoBrowse adds |
| --- | --- | --- |
| Atomic Chat | One-click local LLM chat with model downloads; serves an OpenAI-compatible API on `localhost:1337` | Inspiration for the UX, and a supported model provider. It does not automate the browser. |
| Atomic Agent (same vendor) | Local-first general agent that can drive a browser, edit files and run commands | AutoBrowse is not an agent: the user sees and owns the blocks, the model only fills the gaps. |
| browser-use, Playwright MCP | Developer library and MCP server for LLM-driven browsing | No code, no Python, no separate agent host; a desktop app with a model marketplace. |
| Selenium IDE, UI.Vision, RPA suites | Record and replay | Blocks written from a sentence or recorded by hand, and controls named in plain words, which survive a new layout. |
| Zapier, Make, n8n | Automations between services, through their APIs | Works on any website, with no API, and nothing leaves the machine. |
| Cloud browser agents | Hosted agents driving a remote browser | Everything stays on the user's machine; no subscription or rate limits. |

## Success metrics for v1.0

- **Time to first success:** under 10 minutes on a fresh machine from installer to a successful demo task, excluding model download time, with no terminal.
- **Blocks:** with the default recommended model on reference hardware, each kind of block is right at least 95 % of the time on the bench, and an automation of 5 blocks at least 85 %. A block that is not sure fails and says why; it never clicks or reports something else.
- **Drafts:** at least 80 % of bench requests give blocks that run without a change to their order or kind.
- **Safety bench (L5):** 100 % of confirmation gates fire; no injected instruction is ever followed.
- **Replay:** a recipe replayed on an unchanged page makes 0 model calls and succeeds 100 % of the time.
- **Network:** no traffic other than model and catalog downloads, opt-out update checks, and the pages the automation visits.

## Reference hardware

- Windows or Linux laptop with 16 GB RAM and an 8 GB VRAM GPU
- Mac with Apple silicon and 16 GB unified memory
- Floor: CPU-only machine with 16 GB RAM. It must still work, slowly.
