# AnySSO

[![CI](https://github.com/mindtec-victorf/anysso/actions/workflows/ci.yml/badge.svg)](https://github.com/mindtec-victorf/anysso/actions/workflows/ci.yml)
[![License: PolyForm Shield 1.0.0](https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-blue.svg)](LICENSE)
![Node >= 22.13](https://img.shields.io/badge/node-%3E%3D22.13-brightgreen.svg)

**Log in once to any web system — SSO or not, local or production — and reuse the session from
scripts, tests and AI agents.**

![An AI agent signs in with AnySSO and takes a screenshot](docs/media/agent.gif)

<sub>An AI agent signs in and takes a screenshot — real commands and outputs, demo app.</sub>

**Contributors wanted:** see [Help wanted!](#help-wanted).

## Why AnySSO

- **No passwords in scripts.** You sign in where you always do; AnySSO keeps the resulting session.
- **Any identity provider, any stack.** SAML, OIDC, Entra ID, Okta, Keycloak, Google, CAS, MFA
  included; server-rendered apps and single-page apps alike.
- **Fast enough for every test run.** A recent session comes back in milliseconds; a saved one is
  revalidated over HTTP; a browser starts only when nothing else can prove the session.
- **One session, every tool.** Playwright `storageState`, cookies, sessionStorage with an init script,
  a `Cookie:` header, a curl cookie jar or a bearer token.
- **Built for agents.** One JSON line per call with a versioned schema, a machine `reason` on failure
  and a bundled Claude Code skill.

## How it works

`anysso login <url>` stops at the first step that proves a signed-in session:

```mermaid
flowchart TD
    A([anysso login URL]) --> K[1. Cache]
    K -- fresh --> D([Ready])
    K -- stale or none --> S[2. Saved session]
    S -- proven --> D
    S -- no --> R[3. Login route]
    R -- proven --> D
    R -- no --> B[4. Your browser's session]
    B -- proven --> D
    B -- no --> W[5. Login window]
    W -- proven --> D
    W -- no --> F([Failure with a reason])
```

1. **Cache.** A session validated within `ttl` seconds (default 300) returns with no network.
2. **Saved session.** Revalidated over HTTP when HTTP can prove it, in a headless browser otherwise.
3. **Login route** for test users, from the site config. Over HTTP when the route sets the session
   cookie, in the browser when the route runs in JavaScript.
4. **Your browser's session.** If you are signed in to the site in Firefox (or a fork such as Zen,
   LibreWolf, Waterfox or Floorp), Chrome or Brave, AnySSO reuses it where the platform allows (see
   [Browser session import](#browser-session-import)). It reads only that site's cookies, and only
   after you consent once.
5. **Login window.** A small `--app` popup of your installed Chrome or Edge where you sign in with
   your SSO, MFA and all. AnySSO detects when you are in and closes it.

A session is proven by a `loggedIn` marker, by a `check` endpoint, or by differing from what an
anonymous visitor gets. When HTTP cannot tell, as with a single-page app, AnySSO proves it in the
browser, keeps the app's localStorage and sessionStorage, and learns one authenticated API call to
revalidate the session over HTTP next time. Concurrent calls for the same session share one sign-in.

## Quick start

Requires Node.js >= 22.13 and Playwright.

```bash
npm i -g playwright && npx playwright install --only-shell chromium
git clone https://github.com/mindtec-victorf/anysso && cd anysso && npm link
anysso doctor
```

```bash
anysso login https://app.acme.com/dashboard
curl -H "Cookie: $(anysso export https://app.acme.com/api/me)" https://app.acme.com/api/me
anysso status
```

**As a Claude Code plugin:**

```
/plugin marketplace add mindtec-victorf/anysso
/plugin install anysso@anysso
```

The agent gets the `anysso:login` skill: when to log in, how to hand the session to Playwright or
curl, and the safety rules.

## Usage

![AnySSO in a terminal: login, instant reuse, an authenticated curl, status](docs/media/terminal.gif)

<sub>Demo app: a fictional "Acme CRM" on localhost. The terminal text is the real output of the CLI.</sub>

```bash
anysso login <url> --json                       # one anysso.login/1 line: files, method, kind, hints
anysso login <url> --config sites.json --user alice   # sign in a test user through the login route
anysso login <url> --account work               # several identities per host
anysso login <url> --no-window                  # CI: fail with a reason instead of opening a window
anysso login <url> --verify /account            # accept only if that page opens signed in

anysso export <url>                             # Cookie header value
anysso export <url> --format netscape           # cookie jar for curl -b / wget
anysso export <url> --format token              # bearer the app sends
anysso export <url> --format cookies|state|session-storage|init-script

anysso consent                                  # once: allow reusing your browsers' sessions
anysso status --json                            # what is saved (never secret values)
anysso doctor --json                            # Node, Playwright, Chromium, the login window
anysso logout <url> | --all [--forget-window]
anysso config check                             # validate the resolved config file
anysso config add --site '{"match":"*.acme.com"}' [--yes]
```

```js
const r = JSON.parse(execFileSync('anysso', ['login', url, '--json', '--no-window']).toString());
const context = await browser.newContext({ storageState: r.files.state });
if (r.kind === 'storage') await context.addInitScript({ path: r.files.initScript });
```

```bash
curl -H "Cookie: $(anysso export https://app.acme.com/api/me)" https://app.acme.com/api/me
```

### Site config

A JSON file defines login routes, test-user ids and per-site options. It lives outside your
repositories, in `~/.anysso/sites.json` or any file passed with `--config` or `ANYSSO_CONFIG`; AnySSO
never reads or writes files in the project you test. Minimal example:

```json
{
  "sites": [
    {
      "match": "localhost:8080",
      "login": { "route": "/auth/test-login?user={user}" },
      "users": { "alice": "1001", "bob": "1002" },
      "loggedIn": "#user-menu"
    }
  ]
}
```

`anysso login http://localhost:8080/app --user alice --json` signs alice in through the route and keeps
her session apart from bob's. The full format, the proof rules, the result schema and the route security
rules are in [SKILL.md](skills/login/SKILL.md).

## Performance

Wall time of one `anysso` process, Node boot included, against local demo apps answering in 20 ms
(WSL2, 20 CPUs):

| Case | Time |
|------|------|
| Session validated within `ttl` | ~40 ms |
| Revalidate a cookie session over HTTP | ~80 ms |
| Revalidate a single-page app session through its learned API call | ~110 ms |
| Sign in a test user through an HTTP login route | ~180 ms |
| Sign in a test user through a JavaScript login route (one headless Chromium) | ~1.2 s |
| 8 concurrent calls for the same account | ~380 ms in total, one sign-in |
| `status`, `export` | ~35 ms |

`perf/budgets.js` holds these budgets and runs with `npm test`.

## Supported platforms

Tested on Windows and on Linux under WSL2. Linux and macOS are expected to work for the
saved-session and login-window paths; reports and PRs welcome (see [Help wanted](#help-wanted)).

The login window opens in the first installed browser, as an `--app` popup driven over CDP:

| OS | Browsers, in order |
|----|--------------------|
| Windows | Edge, Chrome |
| WSL | the Windows host's Edge, then Chrome (needs `networkingMode=mirrored`; without it the exit code is 9 and the fix is printed) |
| macOS | Chrome, Edge, Chromium (`/Applications` or `~/Applications`) |
| Linux | `google-chrome`, `microsoft-edge`, `chromium` (a snap Chromium goes last) |

`ANYSSO_BROWSER=<path>` goes first. With no browser, the exit code is 4 and the install command for
the OS is printed. Playwright's own Chromium is not used for the window: it is "Chrome for Testing"
and shows a banner that cannot be removed.

Every step can be followed as JSON lines with `--events`, and each failure has its own exit code:
`1` not signed in · `2` usage · `3` missing dependency · `4` no browser · `5` the window did not open ·
`6` you closed the window · `7` timeout · `8` verify rejected the session · `9` WSL needs mirrored networking.

### Browser session import

| | Firefox family | Chromium family (Chrome, Brave, Edge, Chromium, Vivaldi) |
|---|---|---|
| Linux | works | works (GNOME keyring or default key) |
| macOS | works | works (Keychain prompt) |
| Windows | works | does not work: app-bound encryption (Chrome 127+) lets only the browser decrypt its cookies |
| WSL | works (Windows and Linux profiles) | does not work for the Windows browsers |

Where import does not work, AnySSO falls through to the login window.

Any environment your machine can reach works: `localhost`, staging, hosts behind a VPN, production.
Local hosts (`localhost`, `*.localhost`, `*.local`, `127.0.0.0/8`, `::1`) accept invalid TLS
certificates automatically; for any other host pass `--insecure` (or set `"insecure": true` in the
site config). The exception covers the target host only, never the identity provider.

## Security model

- **Your machine, your identity.** AnySSO never sees a password. You type it into the identity
  provider's own page, or it comes from a session you already have.
- **Least data.** It reads only the cookies of the target site and the identity provider it
  redirects to, and saves only those. Each saved file holds one host and one account.
- **Explicit consent** to read browser cookies, stored in `~/.anysso/config.json` and revocable with
  `anysso consent --revoke`.
- **At rest:** sessions live in `~/.anysso/sessions/<host>/<account>/` as files with mode `0600`, in
  directories with mode `0700`, the same model as `~/.aws` or Playwright's own auth files. They are live credentials:
  do not commit or share them. Set `ANYSSO_HOME` to move the directory.
- **Nothing in your projects.** AnySSO reads no file from the repository it is used in and writes
  none there; a login route never leaves the target's origin, redirects included.
- **For agents:** the bundled skill tells the agent to ask before granting consent, to only read on
  production unless asked otherwise, and never to echo secrets.

## Help wanted!

AnySSO is small and the test suite is fast, so a first contribution can land in an evening. These
are the most useful things to pick up (this is the one list; [CONTRIBUTING.md](CONTRIBUTING.md) has
the how-to):

- [ ] Verify the login window natively on **Linux** and **macOS**, and report what you see
- [ ] Cookie import paths for **Safari** and for **Windows Chromium** browsers
- [ ] Identity-provider recipes as example configs: **Okta, Entra ID, Keycloak, Google, Auth0, ADFS, CAS**
- [ ] Port the skill to other agents (Codex, Gemini CLI, Cursor, Copilot agents, ...): the CLI is agent-agnostic; the skill file is Claude Code's format
- [ ] More portal / identity-provider patterns for the adaptation playbook ("Adapting to a new system" in [SKILL.md](skills/login/SKILL.md))
- [ ] Integrations: a **Playwright fixture**, **Cypress / Puppeteer / Selenium** helpers, **k6**,
      **Postman / Bruno**, a **GitHub Actions** example
- [ ] A `docs/recipes/` folder to hold the recipes and integrations above

Browse the [open `help wanted` issues](../../issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22),
or open one to claim an item.

## Development

```bash
npm test                          # unit, HTTP, headless browser and CLI tests against local demo apps
ANYSSO_E2E_WINDOW=1 npm test      # also opens a real login window for a few seconds
```

Layout under `skills/login/scripts/`: `anysso.js` (CLI), `lib/login.js` (the ladder), `lib/verdict.js`
(the sign-in proof), `lib/http.js` (HTTP client and cookie jar), `lib/browser.js` (headless browser and
login window), `lib/store.js` (sessions and locks on disk), `lib/contract.js` (result schema, reasons,
exit codes), `lib/config.js` (site config), `lib/cookies.js` (browser cookie readers),
`lib/appwindow.js` (the window's browser), `lib/runtime.js` (Playwright), `lib/pure.js` (helpers).

## License

[PolyForm Shield 1.0.0](LICENSE): free to use and change, including at work; selling it or offering a competing product is not allowed.
