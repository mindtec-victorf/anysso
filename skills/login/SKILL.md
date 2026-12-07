---
name: login
description: >
  Use when a task needs to act as a signed-in user on a web system — any site, any stack, any
  environment (localhost, staging, behind a VPN, production), with SSO (SAML, OIDC, Entra ID, Okta,
  Keycloak, Google, CAS, ADFS), a plain login form or a test-login route. Returns a ready session in
  one JSON line: Playwright storageState, cookies, sessionStorage with an init script, a Cookie header,
  a Netscape jar or a bearer token. Triggers: "log in to", "use my session", "I'm already logged in",
  "screenshot the logged page", "call this API as me", "authenticated request", "E2E as user X", "SSO".
---

# AnySSO — sign in once, reuse the session

`scripts/anysso.js` (relative to this skill's directory) ensures a signed-in session for a URL and
hands it to whatever needs it.

## Ensure a session

```bash
node scripts/anysso.js login https://app.acme.com/dashboard --title "Screenshot the Acme dashboard" --json
```

AnySSO walks this ladder and stops at the first step that proves a signed-in session:

1. **Cache.** A session validated less than `ttl` seconds ago (default 300) is returned at once,
   with no network. A session revoked on the server inside that window is still returned: after a
   401, call `login` again with `--fresh`.
2. **Saved session.** Revalidated over HTTP when HTTP can prove it; otherwise in a headless browser.
3. **Login route** from the site config (`login.route`), for test users. Over HTTP when the route's
   response sets the session cookie; in the browser when the route runs in JavaScript.
4. **Your browser's session.** Cookies of the site (and its identity provider) from the user's
   Firefox, Chrome or Brave, after consent.
5. **Login window.** A small `--app` popup of the installed Chrome or Edge (Chrome first) where the
   user signs in, SSO and MFA included, in AnySSO's own profile with extensions and sync off. The
   window runs with no debugging switch, so identity providers that refuse controlled browsers, such
   as Google, accept it. AnySSO follows its pages through the browser's net log, closes it once it is
   back on the target after the sign-in, reads the cookies from the profile and proves them headless;
   the net log is deleted. A site with `afterLogin`, an `insecure` site, a sign-in that left no
   working cookies, and WSL use the controlled window, which also captures sessionStorage. On WSL it
   is the Windows host's browser (needs `networkingMode=mirrored`).

Pass the URL of a page that **requires** sign-in (a dashboard), not a public home. A URL without a
scheme is read as `https://`. In CI and unattended
runs pass `--no-window`. `--title` is required unless `--no-window`: say what the window is for, in the
user's language, so the user knows which task asks for the sign-in. Without it, `login` fails with
`invalid_argument`.

### How AnySSO proves a session

A page counts as signed in when it stays on the target host, off any sign-in route, without a
password field, without a `loggedOut` marker, and with at least one proof:

- the `loggedIn` marker is present;
- the `check` endpoint answers 2xx with the session and 401, 403 or a redirect without it;
- the page differs from what an anonymous visitor gets (the anonymous visit ends on a sign-in page,
  401, 403 or another host).

When HTTP cannot prove it (a single-page app serves the same shell to everyone), AnySSO proves it in
the browser and remembers that for the host. During a browser sign-in it also learns one
authenticated API call the application makes and later revalidates the session by repeating that
call over HTTP. A login proven only by the anonymous difference comes back with a hint to declare a
`loggedIn` marker; declare one for sites that show an error page, instead of a redirect, when the
session ends.

## The result: `anysso.login/1`

With `--json`, stdout carries exactly one line, success or failure, and stderr stays empty:

```json
{
  "schema": "anysso.login/1", "ok": true, "stage": "ready",
  "method": "route", "kind": "cookie", "probe": "http",
  "host": "app.acme.com", "origin": "https://app.acme.com", "account": "alice", "user": "alice",
  "validatedAt": "2026-11-29T19:18:30.321Z", "expiresAt": null,
  "files": { "state": ".../state.json", "cookies": ".../cookies.json",
             "sessionStorage": ".../session-storage.json", "initScript": ".../init.js" },
  "landed": "app.acme.com/dashboard", "trail": ["app.acme.com/dashboard"], "hints": [],
  "events": ".../runs/app.acme.com_alice.ndjson"
}
```

| Field | Meaning |
|-------|---------|
| `method` | where the session came from: `cached`, `saved`, `route`, `browser`, `window` |
| `kind` | `cookie` (the session lives in cookies) or `storage` (it also needs localStorage or sessionStorage) |
| `probe` | how it was proven: `http` or `browser` |
| `files` | `state` (Playwright storageState), `cookies`, `sessionStorage`, `initScript` |
| `trail`, `landed` | pages visited as `host + path`, never a query string or fragment |
| `hints` | what to change in the config when a system needs adapting |

A failure has `ok: false`, `stage`, `reason`, `message`, `landed`, `trail` and `hints`. `reason` is one of:
`no_session`, `expired`, `route_landed_on_login`, `route_not_authenticated`, `route_refused_public_host`,
`route_refused_denylist`, `route_off_origin`, `unknown_user`, `config_not_found`, `config_invalid`,
`invalid_argument`, `no_consent`, `no_browser_session`, `browser_session_rejected`, `verify_failed`,
`window_closed_by_user`, `timeout`, `window_failed`, `needs_browser`, `needs_wsl_mirrored`,
`missing_dependency`, `network_error`, `no_token`, `unexpected`.

Every command answers `--json` with one line: `anysso.status/1`, `anysso.doctor/1`, `anysso.export/1`,
`anysso.config/1`, `anysso.consent/1`, `anysso.logout/1`; a failure keeps the command's schema with
`ok: false` and a `reason`. `doctor` exits 0 and reports each check's `ok`.

| Exit | Stage | What to do |
|------|-------|------------|
| 0 | `ready` | use the session |
| 1 | `not_logged_in` / `error` | read `reason` and `hints`; with `route_landed_on_login`, check that the test user exists |
| 2 | `usage` | fix the command or the config |
| 3 | `missing_dependency` | `npm i -g playwright && npx playwright install --only-shell chromium` |
| 4 | `needs_browser` | no Chrome or Edge: offer the install command; run it only after the user agrees |
| 5 | `window_failed` | no browser opened a window: show `tried` |
| 6 | `window_closed_by_user` | ask whether to try again |
| 7 | `timeout` | ask whether to try again with a larger `--timeout` |
| 8 | `verify_failed` | signed in, but `verify` rejected the session: read the hints |
| 9 | `needs_wsl_mirrored` | offer `networkingMode=mirrored` in `%USERPROFILE%\.wslconfig`, then `wsl --shutdown` |

`--events` adds one JSON line per step before the result (`run`, `strategy`, `busy`, `browser_found`,
`window_open`, `waiting_login`, `window_refocused`, `logged_in`, `saved`), each with `durationMs`.
`window_open` carries `mode: "plain"` for the window without debugging; `strategy` with
`name: "plain_window"` means it closed without a working session and the controlled window follows.
`window_refocused` means another app took the focus and the window was raised once more after 10 s:
tell the user it is in front again. Say the window opened
only after `window_open` and the user signed in only after `saved`. `--verbose` prints human progress
on stderr.

## Use the session

| Consumer | How |
|----------|-----|
| Playwright Test | `use: { storageState: files.state }`; when `kind` is `storage`, also `context.addInitScript({ path: files.initScript })` |
| Playwright | `browser.newContext({ storageState: files.state })`, plus the init script as above |
| Browser CLIs | `--state <files.state>` and `--init-script <files.initScript>`; engines without storageState take `files.cookies` |
| curl | `curl -H "Cookie: $(node scripts/anysso.js export <url>)" <url>` |
| API bearer | `curl -H "Authorization: Bearer $(node scripts/anysso.js export <url> --format token)" <api>` |

`export --format`: `header` (default), `netscape`, `cookies`, `state`, `token`, `session-storage`,
`init-script`. With `--json` it prints `{ "schema": "anysso.export/1", "ok", "format", "value" }`.

### sessionStorage seeding

`init.js` writes the saved sessionStorage into a page before the application runs:

- It writes once per tab and origin, and only on the origins the session holds. After that the
  application owns the state: a profile switch or a sign-out through `removeItem` stays.
- A tab opened by the application (`window.open`, or `target=_blank` without `noopener`) inherits the
  opener's sessionStorage and is not seeded again.
- A new tab without an opener is seeded, even after a sign-out in another tab.
- `sessionStorage.clear()` also clears the seeding mark, so the next navigation of that tab seeds again.

## Users and accounts

`--user <alias>` picks a test user from the config's `users`, and the session is kept under that alias.
`--account <name>` keeps several identities per host without a config. A saved session is returned only
to the user it belongs to.

Concurrent calls for the same session share one sign-in: the first process signs in, the others wait
and receive its result. A globalSetup may start every profile in parallel.

## Site config

AnySSO has no built-in knowledge of any system. A JSON config holds hosts, login routes and per-site
options. It never lives in the repository AnySSO is used in, and AnySSO writes nothing there either.
Precedence: `--config <file>` > `$ANYSSO_CONFIG` > `$ANYSSO_HOME/sites.json`.

```json
{
  "denylist": ["*.prod.acme.com"],
  "sites": [
    {
      "match": ["localhost:8080", "*.test.acme.com"],
      "login": { "route": "/auth/test-login?user={user}" },
      "users": { "alice": "1001", "bob": "1002" },
      "loggedIn": "#user-menu",
      "loggedOut": { "text": "Session expired" },
      "check": "/api/me",
      "ttl": 300,
      "probe": "auto",
      "cookieSites": ["acme.com", "idp.acme.com"],
      "afterLogin": "/dashboard",
      "verify": "/account",
      "timeout": 300,
      "insecure": false,
      "testOnly": false
    }
  ]
}
```

| Key | Effect |
|-----|--------|
| `match` | host (with port), hostname or glob; string or array |
| `login.route` | route that signs in on visit; `{user}` becomes the chosen user's id; relative to the target |
| `login.mode` | `route` (default) or `window` (always use the login window) |
| `login.start` | where the login window opens instead of the target, e.g. an SSO portal; same site; `{origin}` allowed |
| `users` | alias to **test-user id**; pick with `--user <alias>` |
| `loggedIn` | CSS selector, or `{ "selector", "text" }`, present only when signed in. Over HTTP, `text` and a plain `#id` or `.class` are read; any other selector is checked in the browser |
| `loggedOut` | same format: a marker that proves the session ended |
| `check` | path on the target's origin whose 2xx proves the session (an API like `/api/me`) |
| `ttl` | seconds a validation is reused without network; `0` always revalidates |
| `probe` | `auto` (default), `http` or `browser`: how the session is proven |
| `cookieSites` | extra sites to import cookies from, e.g. the identity provider |
| `afterLogin` | where the login window goes when it rests on another host of the same site; `{origin}` allowed |
| `verify` | page on the target's origin that must open signed in before a session is accepted |
| `timeout` | login-window timeout in seconds |
| `insecure` | accept invalid TLS certificates of the target host (loopback always does) |
| `testOnly` | allow the login route on a non-private host |

`--logged-in`, `--verify`, `--timeout` and `--insecure` override the matching key; `--site` adds to
`cookieSites`. Validate a file with `anysso config check`.

**Security of the login route:**

- It runs only on a **private host** (`localhost`, `*.localhost`, `*.local`, `*.test`, `127.0.0.0/8`,
  `::1`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, single-label names) unless the site sets
  `"testOnly": true`.
- A host on the `denylist` is always refused.
- The route must stay on the target's origin, redirects included.
- The config holds test-user **ids, never passwords or tokens**; a secret-bearing key is rejected.

## Adapting to a new system

Read `trail`, `landed` and `hints` and follow the table:

| Observation | Do |
|-------------|----|
| The login window ended on the target's own sign-in form | The system opens from a portal: set `login.start` to the portal's sign-in page |
| Signed in but resting on the portal or identity provider | Set `afterLogin`, often the portal link that opens the system, with `{origin}` |
| Many systems behind one portal | One entry with a glob `match` |
| A hint suggests `loggedIn` | Add a selector only signed-in users see |
| An expired session shows an error page on the same URL | Add `loggedIn` or `loggedOut` |
| A session is accepted on a hand-off page | Add `verify` with a page only signed-in users see |

Show the proposed entry to the user, write it only after they agree, then rerun `login`:

```bash
node scripts/anysso.js config add --site '{"match":"*.acme.com","loggedIn":"#user-menu"}'        # dry run
node scripts/anysso.js config add --site '{"match":"*.acme.com","loggedIn":"#user-menu"}' --yes  # writes $ANYSSO_HOME/sites.json
```

## Environment variables

| Variable | Effect |
|----------|--------|
| `ANYSSO_HOME` | state directory (default `~/.anysso`) |
| `ANYSSO_BROWSER` | Chrome, Edge or Chromium to use first for the login window |
| `ANYSSO_PORT_WAIT_MS` | how long to wait for the login browser's debugging port (default 15000) |
| `ANYSSO_PLAYWRIGHT_DIR` | extra directory to load Playwright from |
| `ANYSSO_CONFIG` | site config file, used when `--config` is not given |
| `ANYSSO_DEBUG` | print the stack of unexpected errors |

## Rules

- **Consent is the user's decision.** Reading browser cookies needs `anysso consent`, once. Ask the user
  first and explain that only the target site's cookies (and its identity provider's) are read.
- **A session is the user's real identity.** On production, only read unless the user asks for a change.
- **Never show secrets.** Do not print cookie values, headers or tokens. Pipe `export` into the command
  that uses it.
- **Sign out** when the task is over on a shared machine: `anysso logout <url>` removes every account of
  that host; `--user` or `--account` removes one; `--all` removes every host; `--forget-window` also
  clears the login window's profile.

## Other commands

```bash
node scripts/anysso.js status --json     # saved sessions: host, account, user, kind, expiry (no values)
node scripts/anysso.js doctor --json     # Node, Playwright, Chromium, the login window's browser, consent
node scripts/anysso.js config check      # validate the resolved config
node scripts/anysso.js consent --revoke  # stop reading browser cookies
```

## Known limits

- Browser import copies cookies only. A site that keeps its sign-in in storage needs one login through
  the route or the window; the saved session then carries its storage.
- Linux Chromium cookies are decrypted through the GNOME keyring (`secret-tool`).
