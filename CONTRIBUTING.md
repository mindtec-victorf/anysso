# Contributing to AnySSO

Thanks for helping. AnySSO lets AI agents and tests sign in to any web system as the user, without
ever seeing a password.

## Ground rules

- **Nothing internal.** No real company, client, hostname, login route, user id or credential in the
  repo or in an issue. Use `acme.com` and `localhost`. System-specific settings belong in your own
  config, outside this repo.
- **English only**, in code, docs and commits.
- **No comments** in code other than a function's one-line purpose.
- **A test for every change**, written to fail first.

## Running the tests

Requires Node.js 22.13 or newer and Playwright (`npm i -g playwright && npx playwright install --only-shell chromium`).

```bash
npm test                        # every test, then the performance budgets
ANYSSO_E2E_WINDOW=1 npm test    # also opens a real login window for a few seconds
```

Tests run against local demo apps (`test/fixtures/apps.js`), in temporary directories, and never
touch your real home. CI runs them on Linux, Windows and macOS.

## Layout

```
skills/login/SKILL.md            the agent-facing reference
skills/login/scripts/anysso.js   the CLI
skills/login/scripts/lib/
  login.js      the ladder: cache, saved session, route, browser session, window
  verdict.js    the sign-in proof
  http.js       HTTP client and cookie jar
  browser.js    headless browser and login window
  store.js      sessions and locks under ~/.anysso
  contract.js   result schemas, reasons, exit codes
  config.js     site config
  cookies.js    browser cookie readers
  appwindow.js  the login window's browser
  runtime.js    loading Playwright
perf/budgets.js                  performance budgets
```

## Help wanted

- Verify the login window by hand on **Linux** and **macOS**, and report what you see.
- Cookie import for **Safari** and for **Windows Chromium** browsers.
- Identity-provider recipes as example configs: **Okta, Entra ID, Keycloak, Google, Auth0, ADFS, CAS**.
- Skill files for other agents: **Codex, Gemini CLI, Cursor, Copilot**.
- Integrations: a **Playwright fixture**, **Cypress / Puppeteer / Selenium** helpers, a **GitHub Actions** example.

Open an issue to claim an item, so work is not duplicated.

## Pull requests

Small and focused, with tests. By contributing you agree to license your work under the PolyForm Shield License 1.0.0.
