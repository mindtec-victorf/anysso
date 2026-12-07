# Changelog

## Unreleased

- **License:** changed from PolyForm Shield 1.0.0 to AGPL-3.0, with a commercial license available.
- **`--title` is required:** `login` without `--no-window` fails with `invalid_argument` when `--title`
  is missing or blank, so every login window tells the user which task asks for the sign-in.
- **Login window without debugging:** the window opens with no debugging switch, so Google and other
  identity providers that refuse controlled browsers accept the sign-in. AnySSO follows its pages in
  the browser's net log, closes it once the sign-in is back on the target, reads the cookies from the
  window's profile and proves them headless. Sites with `afterLogin`, `insecure` sites and WSL keep the
  controlled window, which also follows when the plain one leaves no working session.
- **Clean window profile:** extensions and sync are off in the login window; Chrome comes before Edge
  on Windows.
- **Windows Chromium cookies:** the profile key is unwrapped with DPAPI and AES-256-GCM `v10` values
  are read; cookie expiries beyond 2^53 microseconds no longer fail.

## 1.0.0

AnySSO signs in once to any web system and hands the session to scripts, tests and agents.

- **Ladder:** cache, saved session, login route, the user's browser session, login window. The first
  step that proves a signed-in session wins.
- **HTTP first:** sessions that live in cookies are created and revalidated over HTTP. A headless
  Chromium starts only when HTTP cannot prove the session, at most once per run, without images,
  fonts or media.
- **Proof:** a `loggedIn` or `loggedOut` marker, a `check` endpoint, or the difference from an
  anonymous visit. Sign-in routes, password fields and 401/403 always mean "not signed in".
- **Single-page apps:** the session keeps localStorage and sessionStorage, ships an `init.js` that
  seeds sessionStorage once per tab, and learns an authenticated API call to revalidate over HTTP.
- **Session files:** `sessions/<host>/<account>/` holds `state.json`, `cookies.json`,
  `session-storage.json`, `init.js` and `meta.json`, all private to the user.
- **Users:** `--user <alias>` keeps each test user's session apart; a session is never returned to
  another user.
- **Concurrency:** calls for the same session share one sign-in through a per-session lock.
- **Contract:** `anysso.login/1`, one JSON line on success and on failure, with a closed set of
  `reason` values and exit codes per stage. `status`, `doctor` and `export` answer in JSON too.
- **Output:** with `--json` stderr stays empty; `--verbose` adds human progress; `--events` adds one
  timed JSON line per step.
- **Config:** `loggedIn`, `loggedOut`, `check`, `ttl` and `probe` join `login`, `users`, `verify`,
  `afterLogin`, `cookieSites`, `timeout`, `insecure`, `testOnly` and `denylist`.
- **TLS:** `insecure` applies to the target host only, in HTTP, the headless browser and the login window.
- **Nothing in your projects:** the config comes from `--config`, `ANYSSO_CONFIG` or
  `$ANYSSO_HOME/sites.json`; AnySSO reads and writes no file in the repository it is used in.
- **Hardening:** every request has a total deadline; login routes cannot redirect off the target
  origin; session and lock names are collision-free; stale locks expire; saved metadata keeps no
  credentials or query strings.
