# Changelog

## 0.2.0

- The login window is an `--app` popup of the installed Chrome or Edge on every OS (it was only on
  WSL); Playwright's `launchPersistentContext` is gone, with its tabs, address bar and
  `--no-sandbox` warning. The window comes to the front and, on Windows, is confirmed visible.
- `--title` stays in the window title after the page navigates.
- `--events`: one JSON line per step (`run`, `strategy`, `busy`, `browser_found`, `window_open`,
  `waiting_login`, `logged_in`, `saved`, or the failing stage), also kept in
  `~/.anysso/runs/<host>_<account>.ndjson`.
- One login window at a time: a second login waits (`busy`), then retries the saved session. A window
  left by a login whose process died is closed before a new one opens.
- **Breaking:** new exit codes `4` no browser (with the install command), `5` the window did not open,
  `6` the user closed the window, `7` timeout, `8` verify rejected the session, `9` WSL needs
  `networkingMode=mirrored`. `1` now means only "not logged in with `--no-window`" or an unexpected error.
- **Breaking:** removed `ANYSSO_CHANNEL`, `ANYSSO_OZONE_PLATFORM` and `ANYSSO_NO_NATIVE`; added
  `ANYSSO_BROWSER`. Outside WSL the window profile moves to `~/.anysso/profile-<browser>`, so the
  identity provider asks for one more login. `logout --forget-window` clears every window profile.
