# Spike B — page snapshot size

**Date:** 2026-12-21 · **ADR:** ADR-004 · **Verdict:** accepted, with follow-ups for long pages

## Question

Is an accessibility-tree snapshot with numbered refs compact enough for a 3–8B model? Target from the roadmap: a median of 3k tokens or less on real sites.

## Method

`npm run measure-snapshots -w @autobrowse/bench` opens each page in a headless Chrome, builds the snapshot with no size cap (`buildSnapshot` in `packages/browser`) and estimates tokens at about 4 characters per token. Read-only: it never clicks or types.

## Results

| Tokens | Elements | Lines | Page |
| ---: | ---: | ---: | --- |
| 9,520 | 512 | 1,283 | en.wikipedia.org/wiki/Web_browser |
| 2,421 | 199 | 484 | news.ycombinator.com |
| 5,070 | 181 | 844 | github.com/microsoft/playwright |
| 2,888 | 141 | 277 | developer.mozilla.org/en-US/docs/Web/HTML |
| 2,245 | 123 | 152 | www.bbc.com/news |
| 15 | 0 | 2 | stackoverflow.com/questions (blocked, see below) |
| 2,130 | 152 | 316 | www.python.org |
| 1,749 | 88 | 173 | www.gov.uk |
| 8,028 | 257 | 583 | www.lemonde.fr |
| 5,864 | 255 | 446 | www.ikea.com/us/en |

**Median: 2,655 tokens and 167 elements. 4 pages out of 10 are over 3k tokens.**

## Findings

- The target holds for the median: typical pages fit comfortably in an 8k context with room for the goal, history and instructions.
- Long pages (encyclopedia articles, news front pages, large e-commerce menus) run from 5k to 10k tokens. The driver already caps snapshots at 12,000 characters (about 3k tokens) and says how many lines were left out, but the cut is in document order, so the part the user is looking at can fall outside it.
- Stack Overflow served an empty page to headless Chrome (a bot check). In the app the browser is headed and uses a regular Chrome user agent, so this does not apply there; the bench should treat such pages as "blocked", not as agent failures.

## Follow-ups

1. **Visible area first** (M1): rank nodes by viewport position using `DOMSnapshot.captureSnapshot` bounds, keep what is on screen and just below it, and summarise the rest ("… 340 more lines below; scroll to see them").
2. **Collapse long lists** (M1): show the first items of navigation menus and lists over ~20 links, with a count of the rest.
3. **Bench L4 cases** built from long-page shapes (article, front page, mega-menu) to measure the effect of 1 and 2.
