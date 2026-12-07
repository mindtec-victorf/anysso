<p align="center">
  <img src="docs/media/logo.svg" width="112" alt="AnySSO logo">
</p>

<h1 align="center">AnySSO</h1>

<p align="center"><b>Your AI agents and tests sign in to any web system as you — without ever seeing your password.</b></p>

<p align="center">
  <a href="https://github.com/mindtec-victorf/anysso/actions/workflows/ci.yml"><img src="https://github.com/mindtec-victorf/anysso/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="License: AGPL-3.0"></a>
  <br>
  <img src="https://img.shields.io/badge/Windows-supported-0078D6?logo=windows&logoColor=white" alt="Windows">
  <img src="https://img.shields.io/badge/WSL-supported-4E9A06?logo=linux&logoColor=white" alt="WSL">
  <img src="https://img.shields.io/badge/macOS-supported-000000?logo=apple&logoColor=white" alt="macOS">
  <img src="https://img.shields.io/badge/Linux-supported-FCC624?logo=linux&logoColor=black" alt="Linux">
  <br>
  <img src="https://img.shields.io/badge/Claude_Code-plugin-D97757?logo=anthropic&logoColor=white" alt="Claude Code">
  <img src="https://img.shields.io/badge/Codex-CLI-412991?logo=openai&logoColor=white" alt="Codex">
  <img src="https://img.shields.io/badge/Cursor-CLI-000000?logo=cursor&logoColor=white" alt="Cursor">
  <img src="https://img.shields.io/badge/Gemini_CLI-CLI-8E75B2?logo=googlegemini&logoColor=white" alt="Gemini CLI">
  <img src="https://img.shields.io/badge/any_agent-JSON_CLI-555555" alt="Any agent">
</p>

![An AI agent asks for a sign-in, the user signs in once in a small window, and the agent takes the screenshot](docs/media/login-window.gif)

You sign in once, in a real login window, with your SSO and MFA. AnySSO keeps the session and hands
it to whatever needs it: an AI agent, a Playwright test, a script, `curl`. Next time it is ready in
milliseconds.

- **Any system.** Local, staging or production. SAML, OIDC, Entra ID, Okta, Keycloak, Google, or a
  plain login form.
- **Any agent.** A command-line tool that answers in one JSON line. Claude Code gets a ready-made
  plugin; Codex, Cursor, Gemini CLI or your own scripts call the same command.
- **Fast.** A saved session comes back in ~40 ms. A browser opens only when nothing else can prove
  you are signed in.
- **Safe.** No passwords in scripts or configs, and nothing written to your projects.

## Install

```bash
npm i -g playwright && npx playwright install --only-shell chromium
git clone https://github.com/mindtec-victorf/anysso && cd anysso && npm link
```

In Claude Code, add the plugin instead:

```
/plugin marketplace add mindtec-victorf/anysso
/plugin install anysso@anysso
```

## Use

```bash
anysso login https://app.acme.com/dashboard --title "Screenshot the Acme dashboard"
```

The first time, a login window opens and you sign in. After that, the session is reused.

**From any agent:** tell it to run `anysso login <url> --title "<what the window is for>" --json` and read
[SKILL.md](skills/login/SKILL.md). Claude Code reads it on its own.

**From a test:**

```js
const r = JSON.parse(execFileSync('anysso', ['login', url, '--json', '--no-window']).toString());
const context = await browser.newContext({ storageState: r.files.state });
if (r.kind === 'storage') await context.addInitScript({ path: r.files.initScript });
```

**From a script:**

```bash
curl -H "Cookie: $(anysso export https://app.acme.com/api/me)" https://app.acme.com/api/me
```

## Test users

For test environments, point AnySSO at a login route and sign in as any test user, no window needed.
The config lives in `~/.anysso/sites.json`, never in your repository:

```json
{
  "sites": [
    {
      "match": "localhost:8080",
      "login": { "route": "/auth/test-login?user={user}" },
      "users": { "alice": "1001", "bob": "1002" }
    }
  ]
}
```

```bash
anysso login http://localhost:8080/app --user alice --title "Run the checkout tests" --json
```

## Works on

Windows, WSL, macOS and Linux. Requires Node.js 22.13 or newer.

## Learn more

- [SKILL.md](skills/login/SKILL.md): the full reference — result format, config keys, exit codes.
- [docs/reference.md](docs/reference.md): how sessions are found, performance, platforms, security.
- [CONTRIBUTING.md](CONTRIBUTING.md): how to help.

## License

The code is licensed under the [AGPL-3.0](LICENSE): anyone may use, study, change and redistribute it.

Anyone who offers the software as a network service, changed or not, must publish the source code of their changes under the AGPL.

A commercial license is available for companies that cannot use the AGPL or want other terms. To ask for one, open an issue in this repository titled "Commercial license".
