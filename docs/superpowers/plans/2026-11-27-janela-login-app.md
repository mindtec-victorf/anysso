# Janela de login como app, com etapas verificáveis — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A janela de login do AnySSO vira um popup `--app` de um Chrome/Edge instalado em todo sistema, e cada etapa do login emite um evento com prova e um código de saída próprio.

**Architecture:** O caminho validado no WSL (`openNativeEdge`: spawn do executável com `--app` + `--remote-debugging-port=0`, porta lida do `DevToolsActivePort`, `connectOverCDP`) vira `openAppWindow` em `lib/appwindow.js`, valendo para todos os SOs. Um emissor de eventos (`lib/events.js`) com erros tipados (`StageError`) dá a cada etapa uma linha NDJSON e um código de saída. O `launchPersistentContext` sai do código da janela.

**Tech Stack:** Node.js >= 22.13 (CommonJS), Playwright (`connectOverCDP`, `probe`/`verify` headless), `node:test`.

**Spec:** `docs/superpowers/specs/2026-11-27-janela-login-app-design.md`

## Global Constraints

- Código, comentários, mensagens de log e docs do repo em **inglês** (o repo é EN). Só o spec e este plano estão em PT-BR.
- Node `>=22.13`; nenhuma dependência nova em `package.json`.
- Nenhuma flag de automação do Playwright na janela. Flags que evitam diálogos do sistema são permitidas (`--password-store=basic` no Linux).
- Argumentos de abertura: `--app=<url> --remote-debugging-port=0 --user-data-dir=<perfil> --no-first-run --no-default-browser-check --window-size=W,H [--window-position=X,Y]`.
- Códigos de saída: `0` ok · `1` `not_logged_in` e `error` · `2` `usage` · `3` `missing_dependency` · `4` `needs_browser` · `5` `window_failed` · `6` `window_closed_by_user` · `7` `timeout` · `8` `verify_failed` · `9` `needs_wsl_mirrored`.
- Evento: uma linha JSON `{"ts":"<ISO>","stage":"<etapa>","ok":true|false, ...}`. URLs em eventos só como `host + pathname` (`P.pagePath`), nunca query string.
- Perfil no WSL continua `%LOCALAPPDATA%\anysso` para o Edge (não perder o perfil existente).
- Versão sobe de `0.1.0` para `0.2.0` (quebra de códigos de saída).
- Trabalhar na branch `feat/app-window-everywhere`, criada a partir de `main`.

**Decisão deste plano (desvio pequeno do spec):** o arquivo de eventos é `<ANYSSO_HOME>/runs/<host>_<account>.ndjson` (não `runs/last.ndjson`), porque o spec permite dois logins simultâneos (seção 9.1) e um arquivo único seria sobrescrito pelo outro. O caminho sai no evento inicial `run` e no JSON final (`events`).

## Review Focus

1. **Usuário fecha a janela no meio do SSO** → sai `window_closed_by_user` (6), não `timeout` nem `error`. Teste na Task 5.
2. **Instância órfã de uma execução que morreu** (lock com pid morto, porta ainda respondendo) → é fechada e a janela abre. Teste na Task 4.
3. **Dois logins simultâneos no mesmo perfil** → o segundo emite `busy` e não derruba o primeiro. Teste na Task 4 (lock) e Task 6 (fluxo).
4. **Primeiro candidato sem porta CDP (Edge corporativo)** → tenta o próximo, e `window_failed` lista os motivos de todos. Teste na Task 4.
5. **Título com caracteres especiais/emoji na checagem de visibilidade do Windows** → a busca usa só o texto do `--title` sem o emoji, com `-like` e curingas escapados. Teste na Task 3 (função pura que monta o padrão).

---

### Task 0: Branch

- [ ] **Step 1:** `cd ~/projetos/anysso && git switch -c feat/app-window-everywhere`
- [ ] **Step 2:** `git restore skills/login/scripts/lib/browser.js` (descarta o `chromiumSandbox` feito antes do spec; esse caminho sai na Task 5).
- [ ] **Step 3:** `git add docs/superpowers && git commit -m "docs: design and plan for the app login window"`

---

### Task 1: Título que não some ao navegar

**Files:**
- Modify: `skills/login/scripts/lib/browser.js` (o `keepTitle` dentro de `loginWindow`)
- Test: `test/e2e.test.js`

**Interfaces:**
- Produces: `keepTitle(tag: string): void` exportado por `lib/browser.js` (função serializável para `addInitScript`/`evaluate`).

- [ ] **Step 1: Teste que falha** — `test('keepTitle survives navigation', { skip: !havePw })`: launch headless, `ctx.addInitScript(keepTitle, 'TAG')`, `page.goto(base + '/login')`, depois `page.goto(base + '/gate')`; `assert.equal(await page.title(), 'TAG — Handshake')` e na primeira `'TAG — Sign in'`.
- [ ] **Step 2:** `node --test test/e2e.test.js` → FAIL (`keepTitle` não exportado).
- [ ] **Step 3:** Mover `keepTitle` para o topo do módulo, exportar, e observar `document` em vez de `document.documentElement` (no início do documento o `documentElement` ainda é `null` e o `observe` lança `TypeError`).
- [ ] **Step 4:** `node --test test/e2e.test.js` → PASS.
- [ ] **Step 5:** `git commit -am "fix(login): window title survives navigation"`

---

### Task 2: Eventos, erros tipados e códigos de saída

**Files:**
- Create: `skills/login/scripts/lib/events.js`
- Test: `test/events.test.js`

**Interfaces:**
- Produces:
  - `EXIT: Readonly<Record<string, number>>` com as chaves de Global Constraints.
  - `class StageError extends Error { constructor(stage: string, message: string, data?: object) }` com `.stage`, `.data`, `.exitCode = EXIT[stage] ?? 1`.
  - `createEvents({ file: string|null, stdout: boolean }) → { emit(stage: string, ok: boolean, data?: object): object, file: string|null }`. `emit` grava a linha no `file` (append, cria o diretório, trunca na criação) e, com `stdout`, escreve no stdout. Devolve o objeto emitido.
  - `runFile(home: string, host: string, account: string): string` → `<home>/runs/<safe host>_<safe account>.ndjson`.

- [ ] **Step 1: Testes que falham** em `test/events.test.js`:
  - `EXIT` tem exatamente `{ ok:0, not_logged_in:1, error:1, usage:2, missing_dependency:3, needs_browser:4, window_failed:5, window_closed_by_user:6, timeout:7, verify_failed:8, needs_wsl_mirrored:9 }`.
  - `new StageError('timeout', 'x').exitCode === 7`; estágio desconhecido → `1`.
  - `createEvents({ file, stdout:false }).emit('window_open', true, { pid: 1 })` → o arquivo tem uma linha JSON com `stage`, `ok`, `pid` e `ts` ISO; um segundo `createEvents` no mesmo arquivo começa vazio.
  - `runFile('/h', 'a.b:8080', 'x y')` → `'/h/runs/a.b_8080_x_y.ndjson'`.
- [ ] **Step 2:** `node --test test/events.test.js` → FAIL.
- [ ] **Step 3:** Implementar em `lib/events.js` (reusar a regra de `safe` do `store.js`: exportá-la de lá).
- [ ] **Step 4:** `node --test test/events.test.js` → PASS.
- [ ] **Step 5:** `git add -A && git commit -m "feat(login): stage events and typed exit codes"`

---

### Task 3: Candidatos de navegador, dicas de instalação e WSL mirrored (funções puras)

**Files:**
- Modify: `skills/login/scripts/lib/pure.js` (+ export)
- Test: `test/pure.test.js`

**Interfaces:**
- Produces:
  - `browserCandidates({ platform, wsl, env, home, anyssoHome, exists, which, realpath, winLocalAppData, winEnv }) → Array<{ name: 'custom'|'edge'|'chrome'|'chromium', exe: string, profile: string, windows: boolean, snap: boolean }>` — só os que `exists(exe)`; `ANYSSO_BROWSER` (em `env`) primeiro, com `name:'custom'` e perfil `<anyssoHome>/profile-custom`.
  - `installHint({ platform, wsl, osRelease: string|null }) → { cmd: string|null, url: 'https://www.google.com/chrome/' }`.
  - `wslMirrored({ wslinfo: string|null, wslconfig: string|null }) → boolean`.
  - `windowTitlePattern(title: string) → string` — padrão para `-like` do PowerShell.

Tabela de candidatos (ordem = prioridade):

| Caso | Ordem e caminho | Perfil |
|---|---|---|
| `wsl` | edge `/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`, depois `/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe`; chrome `/mnt/c/Program Files/Google/Chrome/Application/chrome.exe`, depois `<winLocalAppData wsl path>/Google/Chrome/Application/chrome.exe` | edge `<winLocalAppData>\anysso`, chrome `<winLocalAppData>\anysso-chrome` (caminhos Windows), `windows:true` |
| `win32` | edge `%ProgramFiles(x86)%\...\msedge.exe`, `%ProgramFiles%\...\msedge.exe`; chrome `%ProgramFiles%\Google\Chrome\Application\chrome.exe`, `%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe` | `<anyssoHome>\profile-<name>` |
| `darwin` | para `dir` em `/Applications`, `<home>/Applications`: chrome `Google Chrome.app/Contents/MacOS/Google Chrome`, edge `Microsoft Edge.app/Contents/MacOS/Microsoft Edge`, chromium `Chromium.app/Contents/MacOS/Chromium` (ordem chrome, edge, chromium) | `<anyssoHome>/profile-<name>` |
| `linux` | `which` de `google-chrome`, `google-chrome-stable` (chrome), `microsoft-edge`, `microsoft-edge-stable` (edge), `chromium`, `chromium-browser` (chromium); os com `realpath` começando em `/snap/` vão para o fim com `snap:true` | `<anyssoHome>/profile-<name>`; snap: `<home>/snap/chromium/common/anysso` |

Um só candidato por `name` (o primeiro caminho que existe). `custom` (`ANYSSO_BROWSER`) no WSL com caminho em `/mnt/` é `windows:true`, perfil `<winLocalAppData>\anysso-custom`; fora disso, `<anyssoHome>/profile-custom`.

`installHint`: win32 e wsl → `winget install Google.Chrome`; darwin → `brew install --cask google-chrome`; linux com `ID`/`ID_LIKE` de `osRelease` contendo `debian`/`ubuntu` → `wget -O /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb && sudo apt install -y /tmp/chrome.deb`; `fedora`/`rhel` → `sudo dnf install -y chromium`; `arch` → `sudo pacman -S --noconfirm chromium`; senão `cmd:null`.

`wslMirrored`: `true` se `wslinfo` (saída de `wslinfo --networking-mode`) contém `mirrored`; senão, se `wslconfig` tem `networkingMode` = `mirrored` (case-insensitive, ignora espaços) dentro de `[wsl2]`; senão `false`.

`windowTitlePattern`: remove caracteres fora do BMP (emoji), apara, escapa `[`, `]`, `*`, `?`, `` ` `` com crase, e devolve `*<texto>*`.

- [ ] **Step 1: Testes que falham** em `test/pure.test.js` — um `test` por função, com `exists`/`which`/`realpath` falsos:
  - wsl com Edge e Chrome existentes → `['edge','chrome']`, perfil do edge `'C:\\Users\\u\\AppData\\Local\\anysso'`, `windows:true`.
  - win32 só com Chrome em `%LOCALAPPDATA%` → `[chrome]` com aquele caminho.
  - darwin com Edge em `/Applications` e Chrome em `~/Applications` → `['chrome','edge']`.
  - linux com `chromium-browser` → `/snap/bin/chromium` e `google-chrome` → chrome antes, chromium por último com `snap:true` e perfil `<home>/snap/chromium/common/anysso`.
  - `env.ANYSSO_BROWSER='/x/b'` existente → primeiro é `{ name:'custom', exe:'/x/b', windows:false }`; no wsl com `'/mnt/c/b.exe'` → `windows:true`, perfil `'C:\\Users\\u\\AppData\\Local\\anysso-custom'`.
  - nada existe → `[]`.
  - `installHint` para win32, darwin, ubuntu (`ID_LIKE=debian`), fedora, arch, `alpine` (→ `cmd:null`); `url` sempre a do Chrome.
  - `wslMirrored({ wslinfo:'mirrored\n' })` true; `({ wslinfo:null, wslconfig:'[wsl2]\nnetworkingMode = Mirrored\n' })` true; `'[wsl2]\nnetworkingMode=nat'` false; ambos null false.
  - `windowTitlePattern('🔐 Open [CRM] *now*')` → `` '*Open `[CRM`] `*now`**' ``.
- [ ] **Step 2:** `node --test test/pure.test.js` → FAIL.
- [ ] **Step 3:** Implementar as quatro funções em `pure.js` e exportar. Sem I/O: tudo entra por parâmetro.
- [ ] **Step 4:** `node --test test/pure.test.js` → PASS.
- [ ] **Step 5:** `git commit -am "feat(login): browser candidates, install hints and WSL mirrored check"`

---

### Task 4: `openAppWindow` — abrir, travar perfil, órfã, frente, confirmação

**Files:**
- Create: `skills/login/scripts/lib/appwindow.js`
- Create: `test/fixtures/fake-browser.js` (executável, `#!/usr/bin/env node`)
- Test: `test/appwindow.test.js`

**Interfaces:**
- Consumes: `P.browserCandidates`, `P.installHint`, `P.wslMirrored`, `P.windowTitlePattern` (Task 3); `StageError`, `emit` (Task 2); `playwright()` de `lib/browser.js`.
- Produces:
  - `listCandidates() → Candidate[]` (chama `P.browserCandidates` com o ambiente real: `isWsl()`, `which` via PATH, `%LOCALAPPDATA%` via `cmd.exe` no WSL).
  - `acquireLock(host: string) → { release(): void } | { busy: { pid: number, host: string } }` — um lock só para a janela de login, em `<ANYSSO_HOME>/locks/window.lock` (JSON `{pid, host, startedAt}`), criado com `flag:'wx'`; lock de pid morto (`process.kill(pid,0)` lança `ESRCH`) é removido e retomado. Um lock único (e não por perfil) porque o CLI precisa travar antes de saber qual candidato vai abrir, e o usuário só faz um login por vez.
  - `openAppWindow(url: string, { box, title, emit, candidates?: Candidate[], wsl?: boolean, mirrored?: boolean }) → Promise<{ ctx, close(): Promise<void>, candidate: Candidate, windowId: number }>` — `candidates`, `wsl` e `mirrored` só são passados nos testes (padrão: `listCandidates()`, `isWsl()`, `P.wslMirrored` com `wslinfo --networking-mode` e o `.wslconfig` lidos de verdade). Lança `StageError` `needs_browser` (com `install`), `needs_wsl_mirrored` (com `fix`) ou `window_failed` (com `tried: [{name, exe, reason}]`).

Comportamento de `openAppWindow`, em ordem:
1. `wsl` e algum candidato `windows:true` e `!P.wslMirrored(...)` → `needs_wsl_mirrored` com `fix: { file: '%USERPROFILE%\\.wslconfig', set: '[wsl2] networkingMode=mirrored', then: 'wsl --shutdown' }`.
2. Lista vazia → `needs_browser` com `install: P.installHint(...)`.
3. Para cada candidato: `emit('browser_tried', ...)` ao falhar, com `reason`; no sucesso, `emit('browser_found', true, { name, exe })`.
   - Órfã: se o `DevToolsActivePort` do perfil existe e a porta responde em `http://127.0.0.1:<port>/json/version`, `connectOverCDP` + `Browser.close`, e espera até 5 s a porta parar de responder.
   - Apaga o `DevToolsActivePort`, faz spawn (`detached`, `stdio:'ignore'`, `cwd:'/mnt/c'` no WSL) com os argumentos de Global Constraints; no Linux também `--password-store=basic`.
   - Lê a porta (WSL: `cmd.exe /c type`; senão `fs`), polling 300 ms, até 15 s → senão `reason: 'debugging port did not appear in 15s'`.
   - `connectOverCDP`; contexto `browser.contexts()[0]`; página com `http(s)` na URL ou a primeira.
4. Frente: `Browser.getWindowForTarget` → `setWindowBounds` `{windowState:'minimized'}` → `{windowState:'normal'}` → bounds do `box` → `page.bringToFront()`.
5. Confirmação: lê de volta `Browser.getWindowBounds`; sem `windowId` → próximo candidato com `reason: 'no window'`. Em win32/WSL, até o `domcontentloaded` (limite 30 s), roda PowerShell `Get-Process | ? { $_.MainWindowTitle -like '<P.windowTitlePattern(title)>' } | select -first 1 -expand Id`; achou → `visible:true`, não achou → `visible:'unconfirmed'`. Outros SOs → `visible:'cdp'`.
6. `emit('window_open', true, { name, pid?: <id do PowerShell>, windowId, bounds, title: <document.title>, visible })`.

`fake-browser.js` lê `FAKE_BROWSER_MODE`: `noport` (sai em seguida), `hang` (fica vivo 20 s sem escrever porta). Recebe `--user-data-dir=<dir>` como o real.

- [ ] **Step 1: Testes que falham** em `test/appwindow.test.js` (com `ANYSSO_HOME` temporário; sem janela de verdade):
  - `openAppWindow` com `candidates: []` → rejeita com `StageError` `stage:'needs_browser'`, `exitCode:4`, `data.install.url` do Chrome.
  - dois candidatos `fake-browser` (`noport`) → rejeita com `window_failed` (5), `data.tried.length === 2`, e o emissor recebeu 2 `browser_tried` com `reason` contendo `debugging port`. (Ajustar o limite de 15 s por `ANYSSO_PORT_WAIT_MS` só nos testes, para o teste levar ~1 s.)
  - `wsl:true, mirrored:false` com candidato `windows:true` → `needs_wsl_mirrored` (9) com `data.fix.then === 'wsl --shutdown'`.
  - `acquireLock('a')` duas vezes no mesmo processo → a segunda devolve `{ busy: { pid: process.pid, host: 'a' } }`; depois de `release()`, adquire.
  - `window.lock` escrito à mão com `pid: 999999` (morto) → `acquireLock('b')` adquire.
- [ ] **Step 2:** `node --test test/appwindow.test.js` → FAIL.
- [ ] **Step 3:** Implementar `lib/appwindow.js` portando `openNativeEdge`, `popupArgs`, `forcePopup`, `workArea`/`popupBox` de `browser.js` (esses saem de lá na Task 5). `ANYSSO_PORT_WAIT_MS` lido com padrão 15000.
- [ ] **Step 4:** `node --test test/appwindow.test.js` → PASS.
- [ ] **Step 5:** `git add -A && git commit -m "feat(login): app window on every OS with profile lock and orphan cleanup"`

---

### Task 5: `loginWindow` usa `openAppWindow`; fechar e tempo esgotado tipados

**Files:**
- Modify: `skills/login/scripts/lib/browser.js` (remove `openNativeEdge`, `openWindow`, `linuxHeadedArgs`, `popupArgs`, `forcePopup`, `workArea`, `popupBox`, `launchPersistentContext`; `loginWindow` recebe `emit`)
- Test: `test/e2e.test.js`

**Interfaces:**
- Consumes: `openAppWindow` (Task 4), `StageError`/`emit` (Task 2), `keepTitle` (Task 1).
- Produces: `loginWindow(url, { selector, insecure, timeoutMs, log, size, afterLogin, start, title, emit })` — mesmo retorno de hoje; lança `StageError('window_closed_by_user')` quando o browser desconecta ou não sobra página, `StageError('timeout')` no fim do prazo. Emite `waiting_login` (`url: P.pagePath`) após abrir e `logged_in` (`url`, `polls`) ao detectar.

- [ ] **Step 1: Atualizar o teste de janela real** (`ANYSSO_E2E_WINDOW`): rodar com `--events --json`; ler as linhas do stdout; `assert.deepEqual` da sequência de `stage` contendo, nesta ordem, `browser_found`, `window_open`, `waiting_login`, `logged_in`, `saved`; `window_open.visible` ∈ `[true, 'unconfirmed', 'cdp']`. (Este teste depende da Task 6 para `--events`; rodar no fim da Task 6.)
- [ ] **Step 2:** Implementar: `const win = await openAppWindow(startUrl, { box, title: tag, emit })`; `addInitScript(keepTitle, tag)` antes do `goto`; `win.ctx.browser().on('disconnected', ...)` marca fechado; laço de polling lança os `StageError` acima.
- [ ] **Step 3:** `npm test` → testes existentes PASS (o de janela continua pulado sem `ANYSSO_E2E_WINDOW`).
- [ ] **Step 4:** `git commit -am "refactor(login): login window runs on openAppWindow; closed and timeout are typed"`

---

### Task 6: CLI — `--events`, estratégias, `busy`, códigos, `logout`, `doctor`

**Files:**
- Modify: `skills/login/scripts/anysso.js`
- Test: `test/e2e.test.js`

**Interfaces:**
- Consumes: Tasks 2 a 5.
- Produces: flag `--events`; JSON final ganha `events` (caminho do NDJSON) e, em falha, `stage`.

Comportamento:
- No início do `login`: `ev = createEvents({ file: runFile(store.HOME(), host, account), stdout: !!o.events })`; `emit('run', true, { host, account, events: ev.file })`.
- Cada estratégia: `emit('strategy', ok, { name: 'saved'|'route'|'browser_cookies'|'window', reason? })`. `verify` rejeitado em estratégia anterior à janela → `strategy` com `ok:false, reason:'verify_failed'` e segue.
- Antes da janela: `acquireLock(host)` (liberar no `finally`); `busy` → `emit('busy', false, { pid, host })`, polling 1 s até liberar ou estourar o `--timeout` (→ `StageError('timeout')`); ao liberar, repetir o `probe` da sessão salva; logado → `done`.
- Janela + `verify` rejeitado → `StageError('verify_failed')` (8). Sem sessão e `--no-window` → `emit('not_logged_in', false)`, sai 1.
- `done` emite `saved` (`file`, `verified: boolean`).
- Handler final: `StageError` → `emit(e.stage, false, { message, ...e.data })`, `failJson` com `stage`, sai `e.exitCode`. Erro inesperado → `stage:'error'`, 1. Mantém `usage` (2) e `missing_dependency` (3) como hoje.
- `logout --forget-window`: apaga `<ANYSSO_HOME>/profile*` e, no WSL, `%LOCALAPPDATA%\anysso` e `%LOCALAPPDATA%\anysso-chrome` via `cmd.exe /c rmdir /s /q`.
- `doctor`: linha `ok   login window: <name> (<exe>)` ou `MISS login window: no Chrome/Edge — <install.cmd || install.url>`; no WSL, `ok|MISS WSL networkingMode=mirrored`.
- Cabeçalho do arquivo e `HELP`: tabela de códigos de Global Constraints e a flag `--events`.

- [ ] **Step 1: Testes que falham** em `test/e2e.test.js`:
  - `login ... --no-window --no-browser --events --json` sem sessão → status 1; as linhas do stdout têm `stage` `run`, `strategy` (`ok:false`), `not_logged_in`; a última linha é o JSON final com `ok:false` e `stage:'not_logged_in'`; o arquivo `events` existe com as mesmas linhas de evento.
  - Sessão salva válida com `--events --json` → linhas `run`, `strategy` (`name:'saved', ok:true`), `saved`; status 0.
  - `ANYSSO_BROWSER=<fake-browser noport>` e `PATH` sem navegadores, `--fresh --no-browser --timeout 5 --events --json` → status 5, último JSON `stage:'window_failed'`. (No WSL, rodar com `ANYSSO_TEST_NOT_WSL=1`, que `isWsl()` respeita só para teste — documentar na tabela de variáveis como "tests only".)
  - `doctor` imprime uma linha `login window:`.
- [ ] **Step 2:** `node --test test/e2e.test.js` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** `npm test` → PASS. Depois, `ANYSSO_E2E_WINDOW=1 node --test test/e2e.test.js` no WSL → o teste de janela real passa com a sequência da Task 5.
- [ ] **Step 5:** `git commit -am "feat(login): --events, distinct exit codes, busy wait, doctor shows the login browser"`

---

### Task 7: Documentação, versão e verificação manual

**Files:**
- Modify: `skills/login/SKILL.md`, `README.md`, `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`
- Create: `CHANGELOG.md`

- [ ] **Step 1: SKILL.md** — nova seção "Run it and report only what the events prove":
  - rodar `login` com `--events --json`, em segundo plano, com tempo de espera maior que `--timeout`;
  - avisar o usuário que a janela vai abrir e para quê; dizer que abriu só depois de `window_open`; que logou só depois de `logged_in`/`saved`;
  - ação por código: 4 → oferecer o comando `install.cmd` (ou o link) e só rodar com o ok do usuário; 9 → oferecer aplicar `fix`; 6 e 7 → perguntar se tenta de novo; 5 → mostrar `tried`;
  - nunca resumir saída diferente de 0 como "logou".
  - Tabela de variáveis: remover `ANYSSO_CHANNEL`, `ANYSSO_OZONE_PLATFORM`, `ANYSSO_NO_NATIVE`; adicionar `ANYSSO_BROWSER` (caminho de um Chrome/Edge para a janela), `ANYSSO_PORT_WAIT_MS` e `ANYSSO_TEST_NOT_WSL` (tests only). Linha de códigos de saída = Global Constraints. Passo 4 da lista de estratégias: janela `--app` de Chrome/Edge instalado.
- [ ] **Step 2: README.md** — mesmas variáveis e códigos; o fluxograma (`W1 -- no --> F([Exit 1])`) passa a mostrar os códigos 4/5/6/7; tabela "which browser opens the login window" por SO (a tabela de candidatos da Task 3).
- [ ] **Step 3:** `CHANGELOG.md` com `## 0.2.0` (quebras: códigos de saída, variáveis removidas, perfil novo fora do WSL = um login a mais no IdP) e versão `0.2.0` nos três manifests.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5: Verificação manual no WSL** (registrar o resultado no PR):
  - `node skills/login/scripts/anysso.js login https://login.microsoftonline.com --fresh --no-browser --events --json --title "Teste AnySSO" --timeout 20` → janela Edge `--app` na frente, título "🔐 Teste AnySSO — …" após navegar; fechar a janela → saída 6.
  - Repetir com `ANYSSO_BROWSER="/mnt/c/Program Files/Google/Chrome/Application/chrome.exe"` → janela Chrome `--app`.
  - Matar o processo `node` no meio (janela aberta) e rodar de novo → a órfã fecha e uma janela nova abre.
- [ ] **Step 6:** `git add -A && git commit -m "docs: app window, events and exit codes; release 0.2.0"`
