# Janela de login como app, em todo sistema, com etapas verificáveis

Data: 2026-11-27 · Status: rascunho para aprovação

## Intenção

A janela de login do AnySSO precisa sair **quase perfeita** para quem usa. Hoje ela só fica boa num cenário: WSL com Edge do Windows e `networkingMode=mirrored`. Em qualquer outro caso cai no `launchPersistentContext` do Playwright, que abre um navegador comum: abas, barra de endereço, aviso de `--no-sandbox`, título perdido.

A segunda dor é de confiança: o agente diz "abri a janela" e ela não abriu. Hoje tudo que dá errado sai com código 1 e texto solto no stderr. O agente não tem como saber em que etapa parou.

## Objetivos

1. Em Windows, WSL, macOS e Linux, a janela de login é um popup `--app` (sem abas nem barra de endereço) de um Chrome ou Edge **instalado**, controlado por CDP. É o método que já roda validado no WSL.
2. O título passado em `--title` fica na barra da janela em todas as páginas, inclusive depois de navegar.
3. A janela aberta vem para a frente.
4. Cada etapa emite um evento com prova. O agente só pode afirmar uma etapa depois de ver o evento dela.
5. Sem navegador utilizável, o AnySSO não improvisa: devolve o que falta e o comando para instalar. O agente oferece a instalação ao usuário.

## Não objetivos

- Safari. O `safaridriver` exige liberação de admin, mostra borda de automação, usa perfil efêmero e não vê a rede.
- Webview nativo (`@webviewjs/webview`, Tauri, pywebview). O Entra ID com Acesso Condicional bloqueia login no WebView2 (erro 53000), o Google bloqueia OAuth em webview embutido, e o projeto é pequeno (v0.6, Node 24+).
- Instalar navegador sem o ok do usuário.

## Antiobjetivos (falha mesmo que funcione)

- Qualquer faixa ou aviso na janela: "Chrome for Testing", `--no-sandbox`, "controlado por software automatizado".
- O agente relatar "abri" ou "logou" sem o evento correspondente.
- A janela abrir atrás de outras e o usuário não a achar.

## Abordagens consideradas

| Abordagem | Troca | Decisão |
|---|---|---|
| **A. Chrome/Edge instalado com `--app` + CDP em todo SO** | Zero dependência nova; cookies HttpOnly e Bearer pela rede; perfil persistente. Exige Chrome ou Edge na máquina (o Windows sempre tem o Edge). | **Escolhida** (usuário viu o Chrome do Windows em `--app` e aprovou) |
| B. Remendar o `launchPersistentContext` (`--app`, `ignoreDefaultArgs`) | Menos código, mas dois caminhos diferentes e janela extra em branco. | Descartada |
| C. Chromium baixado pelo Playwright em `--app` | Desde o Playwright 1.57 é "Chrome for Testing", com faixa impossível de remover. | Descartada (o usuário viu e reprovou) |
| D. Webview nativo como plano B | Leve, mas quebra SSO corporativo e Google; Bearer só por script injetado. | Descartada: sem navegador, oferecemos instalar o Chrome |
| E. Safari via `safaridriver` | Ver Não objetivos. | Descartada |

## Desenho

### 1. Um caminho só: `openAppWindow`

O `openNativeEdge` vira `openAppWindow(url, box)`, sem a trava `isWsl()`. O `launchPersistentContext` sai do código da janela; o Playwright segue só para `probe`/`verify` headless e para `connectOverCDP`.

Ordem de candidatos, o primeiro que existir vence. `ANYSSO_BROWSER=<caminho>` vai na frente de todos.

| Sistema | Candidatos |
|---|---|
| WSL | Edge do Windows, Chrome do Windows (exige mirrored; ver item 6) |
| Windows | Edge (`Program Files (x86)` e `Program Files`), Chrome (`Program Files` e `%LOCALAPPDATA%`) |
| macOS | `/Applications` e `~/Applications`: Google Chrome, Microsoft Edge, Chromium |
| Linux | No PATH: `google-chrome`, `google-chrome-stable`, `microsoft-edge`, `microsoft-edge-stable`, `chromium`, `chromium-browser` |

A resolução de candidatos fica numa função pura testável (recebe plataforma, "existe?" e PATH; devolve a lista).

Argumentos de abertura, iguais aos do WSL de hoje: `--app=<url> --remote-debugging-port=0 --user-data-dir=<perfil> --no-first-run --no-default-browser-check --window-size --window-position`. Nada de flags do Playwright.

Perfil: um diretório por navegador dentro da casa do AnySSO (`.../anysso/profile-edge`, `.../anysso/profile-chrome`). Diretório não padrão é obrigatório desde o Chrome 136 para o `--remote-debugging-port` funcionar. No WSL continua em `%LOCALAPPDATA%\anysso`, para o perfil já existente não se perder.

Porta: lida do `DevToolsActivePort` do perfil. No WSL via `cmd.exe` (como hoje); nos outros, `fs` direto.

### 2. Instância órfã

Uma janela antiga do AnySSO com o mesmo perfil faz o novo processo só repassar a URL e sair, e o arquivo de porta não aparece. Provável causa de "disse que abriu e nem abriu". Antes de abrir: se o `DevToolsActivePort` existe e a porta responde, conecta e fecha essa instância (`Browser.close`), depois abre de novo.

### 3. Janela na frente e confirmada

Depois de conectar:

1. `Browser.getWindowForTarget` → `Browser.setWindowBounds` com `minimized` e depois `normal` (força a janela para a frente no Windows), e `page.bringToFront()`.
2. Lê de volta: id da janela, posição, tamanho, estado e título da página.
3. Windows/WSL: confirma por PowerShell que existe uma janela visível de nível superior com o nosso título (`Get-Process ... MainWindowTitle` ou EnumWindows). Nos outros sistemas, `visible` sai como `"cdp"` (confirmado só pelo CDP).

Só então sai o evento `window_open`. Se o CDP conectar mas a janela não for confirmada em 5 s, o erro é `window_not_visible`.

### 4. Título que não some

O `MutationObserver` passa a vigiar `document`, não `document.documentElement` (que ainda não existe quando o script de início roda e fazia o script quebrar com `TypeError`). Confirmado por teste: o título agora sobrevive à navegação.

### 5. Eventos e códigos de saída

Com `--events`, cada etapa vira uma linha JSON no stdout (o resultado final do `--json` continua sendo a última linha). Toda execução também grava as linhas em `<casa do AnySSO>/runs/last.ndjson`, para um agente que rodou em segundo plano ler depois.

Formato: `{"ts":"<ISO>","stage":"<etapa>","ok":true|false, ...prova}`.

| Etapa | Prova |
|---|---|
| `strategy` | qual estratégia está tentando (`saved`, `route`, `browser_cookies`, `window`) e o resultado |
| `browser_found` | nome e caminho do executável |
| `window_open` | pid, id da janela, posição, tamanho, título, `visible` |
| `waiting_login` | URL da página carregada (só `host + pathname`) |
| `logged_in` | URL e quantas leituras seguidas confirmaram |
| `saved` | arquivo e se o `verify` passou |

Erros, cada um com código de saída próprio:

| Código | Etapa de erro | Quando |
|---|---|---|
| 0 | — | logado e salvo |
| 1 | `not_logged_in` | sem sessão e `--no-window` |
| 2 | `usage` | argumento inválido (como hoje) |
| 3 | `missing_dependency` | sem Playwright (como hoje) |
| 4 | `needs_browser` | nenhum Chrome/Edge; traz `install` com o comando do SO |
| 5 | `window_failed` | o navegador não abriu, a porta não apareceu ou a janela não foi confirmada; traz o motivo |
| 6 | `window_closed_by_user` | o usuário fechou a janela antes de logar |
| 7 | `timeout` | passou do `--timeout` sem login |
| 8 | `verify_failed` | logou, mas o `verify` rejeitou a sessão |
| 9 | `needs_wsl_mirrored` | WSL sem mirrored; traz o conserto |

Comandos do `needs_browser`: Windows `winget install Google.Chrome` · macOS `brew install --cask google-chrome` · Linux o comando da distro detectada (`apt`, `dnf`, `pacman`), ou o link oficial quando não der para detectar.

### 6. WSL sem mirrored

Sem mirrored, o WSL não alcança o CDP do Edge do Windows. Hoje isso cai num navegador Linux no WSLg (borda feia, fontes faltando). Passa a ser o erro `needs_wsl_mirrored` com o conserto exato: `networkingMode=mirrored` em `%USERPROFILE%\.wslconfig` e `wsl --shutdown`. O agente oferece aplicar.

### 7. Regras na SKILL.md

- Rodar `login` com `--events --json`, em segundo plano, com tempo maior que o `--timeout`.
- Avisar o usuário que a janela vai abrir e para quê; dizer "abri" só depois de `window_open`.
- Repassar ao usuário cada etapa relevante; em erro, agir pelo código: 4 → oferecer instalar; 9 → oferecer o conserto do WSL; 6 → perguntar se tenta de novo; 7 → idem.
- Nunca resumir um código diferente de 0 como "logou".

### 8. `doctor`

Passa a dizer qual navegador a janela vai usar (ou `MISS` com o comando de instalação) e, no WSL, se o mirrored está ligado.

### 9. Decisões tomadas na revisão (chamadas do autor, corrigíveis)

1. **Dois logins ao mesmo tempo.** Cada perfil ganha um lock `<perfil>/anysso.lock` com o pid do processo `anysso` dono. Se o dono está vivo, o segundo login emite `busy` (com o host do outro) e espera o lock liberar, dentro do próprio `--timeout`; ao liberar, tenta de novo a partir da sessão salva (o primeiro login pode ter resolvido o IdP). Só é "órfã" (seção 2) a instância cujo dono morreu: essa é fechada.
2. **Candidato que falha passa para o próximo.** Cada tentativa emite `browser_tried` (nome, caminho, motivo da falha). `window_failed` (5) só sai quando todos falharam, com a lista de motivos. Cobre o Edge corporativo com `RemoteDebuggingAllowed=false`.
3. **Confirmação da janela.** Conta como aberta quando o CDP devolve a janela (`Browser.getWindowForTarget` com bounds e estado `normal`) — isso já prova que ela existe. A checagem de visibilidade no Windows/WSL procura pelo título até o fim da carga da página (mesmo limite de 30 s da navegação). Sem confirmação visual, a janela **não** é fechada: `window_open` sai com `"visible":"unconfirmed"` e o login segue. Não usar o pid do `spawn` (no WSL é do lado Linux).
4. **Flags que evitam diálogos do sistema são permitidas.** A proibição vale para flags de automação do Playwright. No Linux entra `--password-store=basic`. Chromium snap (`chromium-browser` do Ubuntu) fica por último na lista, com o perfil em `~/snap/chromium/common/anysso` (o snap não grava em pasta oculta).
5. **Códigos de saída.** Quebra compatível com versão nova: 0.x sobe o minor, README e SKILL.md atualizados, CHANGELOG com a tabela. Nenhum consumidor local depende do código 1. Erro inesperado (probe caiu, rede fora) continua sendo 1, com etapa `error`. Cada estratégia que falha antes da janela (sessão salva expirada, cookies do navegador rejeitados, `verify` rejeitou) vira evento `strategy` com `ok:false` e o motivo.
6. **Perfil antigo.** Sem migração: no macOS/Linux/Windows nativo o `~/.anysso/profile` antigo é ignorado e o usuário faz login no IdP uma vez a mais. No WSL o perfil `%LOCALAPPDATA%\anysso` continua o mesmo. `logout --forget-window` passa a apagar todos os perfis de janela, incluindo o do WSL no Windows.

## Testes

- Unitários: resolução de candidatos por SO, formato dos eventos, mapeamento erro → código de saída, título com `observe(document)` (headless).
- Ponta a ponta com um "navegador falso" (script que escreve `DevToolsActivePort` e sai, ou que não escreve) para cobrir `window_failed` e instância órfã sem abrir janela de verdade.
- Manual: WSL (Edge e Chrome do Windows) e Windows nativo, se houver `node.exe`. macOS e Linux nativo ficam marcados "não testado" no `doctor`, como hoje.

## Já feito nesta sessão (sem commit)

- `chromiumSandbox: true` no `launchPersistentContext`. Esse caminho sai com este desenho, então essa mudança some junto.

## Fica a critério de quem implementar

- Nomes internos de funções e onde fica a função pura de candidatos (`pure.js` parece o lugar).
- Como detectar a distro Linux para o comando de instalação.
- Intervalo de polling da confirmação de janela.
