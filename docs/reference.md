# AnySSO reference

The agent-facing reference — result schema, reasons, exit codes, every config key — is
[SKILL.md](../skills/login/SKILL.md). This page holds the rest.

## How a session is found

`anysso login <url>` stops at the first step that proves a signed-in session:

1. **Cache.** A session validated within `ttl` seconds (default 300) returns with no network.
2. **Saved session.** Revalidated over HTTP when HTTP can prove it, in a headless browser otherwise.
3. **Login route** for test users, from the site config. Over HTTP when the route sets the session
   cookie, in the browser when the route runs in JavaScript.
4. **Your browser's session.** Cookies of the site from Firefox (and its forks), Chrome or Brave,
   after you consent once.
5. **Login window.** A small popup of your installed Chrome or Edge where you sign in with SSO and MFA.

A session is proven by a `loggedIn` marker, by a `check` endpoint, or by differing from what an
anonymous visitor gets. Single-page apps are proven in the browser once; AnySSO keeps their
localStorage and sessionStorage and learns one authenticated API call to revalidate over HTTP.
Concurrent calls for the same session share one sign-in.

## Performance

Wall time of one `anysso` process, Node boot included, against local apps answering in 20 ms:

| Case | Time |
|------|------|
| Session validated within `ttl` | ~40 ms |
| Revalidate a cookie session over HTTP | ~80 ms |
| Revalidate a single-page app session through its learned API call | ~110 ms |
| Sign in a test user through an HTTP login route | ~190 ms |
| Sign in a test user through a JavaScript login route | ~1.4 s |
| 8 concurrent calls for the same account | ~300 ms in total, one sign-in |

`perf/budgets.js` holds these budgets and runs with `npm test`.

## Platforms

The test suite runs on Linux, Windows and macOS in CI, and on WSL. The login window opens in the
first installed browser:

| OS | Browsers, in order |
|----|--------------------|
| Windows | Edge, Chrome |
| WSL | the Windows host's Edge, then Chrome (needs `networkingMode=mirrored`) |
| macOS | Chrome, Edge, Chromium |
| Linux | `google-chrome`, `microsoft-edge`, `chromium` |

`ANYSSO_BROWSER=<path>` goes first. The login window is verified by hand on Windows and WSL.

Reusing your browser's session:

| | Firefox family | Chromium family |
|---|---|---|
| Linux | works | works (GNOME keyring or default key) |
| macOS | works | works (Keychain prompt) |
| Windows | works | not readable (app-bound encryption) |
| WSL | works | not readable for Windows browsers |

Where import does not work, AnySSO falls through to the login window.

## Security

- AnySSO never sees a password: you type it into the identity provider's own page.
- It reads only the cookies of the target site and its identity provider, after consent.
- Sessions live in `~/.anysso/sessions/` with mode `0600`. They are live credentials.
- It reads and writes no file in the project it is used in.
- Invalid TLS certificates are accepted only for the target host, never the identity provider.

## Development

```bash
npm test                          # unit, HTTP, browser and CLI tests, then performance budgets
ANYSSO_E2E_WINDOW=1 npm test      # also opens a real login window for a few seconds
```
