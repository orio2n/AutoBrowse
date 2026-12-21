# Security policy

AutoBrowse drives a real browser on real accounts, so security reports are taken seriously.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's **Report a vulnerability** button on the repository's Security tab, not in a public issue. Include what you found, how to reproduce it, and its impact. You will get an answer as soon as a maintainer can look at it.

## What is in scope

- A web page making the agent act against the user's goal (prompt injection) or skipping a confirmation gate
- Credentials, secrets or page content leaving the machine, or reaching prompts, logs or bench traces
- A page in the automation browser reaching the app's UI, IPC or Node.js
- Recipe files or model files that can run code or bypass gates when imported
- Weaknesses in model or catalog download integrity checks

## What is out of scope

- Sites detecting or blocking automation: AutoBrowse does not try to hide from bot detection, by design
- Mistakes a model makes on a benign page without bypassing a gate: please open a regular issue with a bench task that reproduces it

## Supported versions

There is no release yet. Until v1.0, fixes land on the default branch only.
