'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const MEDIA = path.join(__dirname, '..');
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const W = 960, H = 540, LENGTH_MS = 17000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-window-'));

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
body{width:${W}px;height:${H}px;overflow:hidden;font-family:Inter,"Segoe UI",system-ui,sans-serif;background:radial-gradient(1200px 700px at 70% 20%,#1d3557 0%,#0b1220 60%)}
.term{position:absolute;left:28px;top:28px;width:600px;height:484px;border-radius:12px;background:#0d1117;border:1px solid #2b3440;box-shadow:0 20px 60px #0009;overflow:hidden}
.bar{height:34px;display:flex;align-items:center;gap:8px;padding:0 14px;background:#161b22;border-bottom:1px solid #2b3440;color:#8b949e;font-size:13px}
.dot{width:11px;height:11px;border-radius:50%}
.body{padding:16px 18px;font:13.5px/1.55 "JetBrains Mono","DejaVu Sans Mono",monospace;color:#c9d1d9}
.line{opacity:0;transform:translateY(6px);transition:opacity .35s,transform .35s;margin-bottom:8px;white-space:pre-wrap}
.line.on{opacity:1;transform:none}
.you{color:#a5b4fc}.agent{color:#7ee787}.cmd{border-left:3px solid #d29922;background:#161b22;padding:8px 10px;border-radius:6px}
.cmd b{color:#d29922;font-weight:600}.json{background:#010409;border:1px solid #21262d;padding:8px 10px;border-radius:6px;color:#8b949e}
.json .k{color:#79c0ff}.json .v{color:#a5d6ff}.json .ok{color:#56d364;font-weight:700}
.muted{color:#6e7681}
.popup{position:absolute;left:560px;top:52px;width:340px;height:440px;border-radius:12px;background:#f5f6f8;box-shadow:0 30px 80px #000c;overflow:hidden;opacity:0;transform:scale(.92) translateY(14px);transition:opacity .4s,transform .4s}
.popup.on{opacity:1;transform:none}
.popup.off{opacity:0;transform:scale(.96);transition:opacity .45s,transform .45s}
.ptitle{height:32px;display:flex;align-items:center;gap:8px;padding:0 12px;white-space:nowrap;overflow:hidden;background:#e6e8ec;color:#30363d;font-size:12.5px;border-bottom:1px solid #d0d4da}
.sso{padding:28px 26px}
.logo{font-weight:800;font-size:22px;color:#3b5bdb;letter-spacing:-.4px}.logo span{color:#0b1220}
.sub{color:#57606a;font-size:13.5px;margin:6px 0 22px}
label{display:block;font-size:11.5px;font-weight:600;color:#30363d;margin:12px 0 6px}
.input{height:38px;border:1px solid #c9ced6;border-radius:8px;background:#fff;padding:0 12px;display:flex;align-items:center;font-size:14px;color:#0b1220}
.input.focus{border-color:#3b5bdb;box-shadow:0 0 0 3px #3b5bdb22}
.caret{display:inline-block;width:1px;height:16px;background:#0b1220;margin-left:1px;animation:blink 1s steps(1) infinite}
@keyframes blink{50%{opacity:0}}
.btn{margin-top:22px;height:40px;border-radius:8px;background:#3b5bdb;color:#fff;font-weight:600;font-size:14px;display:flex;align-items:center;justify-content:center;transition:transform .12s,background .2s}
.btn.press{transform:scale(.97);background:#2f4ac0}
.mfa{position:absolute;inset:32px 0 0 0;background:#f5f6f8;padding:40px 26px;text-align:center;opacity:0;transition:opacity .35s}
.mfa.on{opacity:1}
.phone{width:64px;height:64px;margin:10px auto 18px;border-radius:50%;background:#e7ecff;display:flex;align-items:center;justify-content:center;font-size:30px}
.spin{width:26px;height:26px;margin:18px auto 0;border:3px solid #c9d3ff;border-top-color:#3b5bdb;border-radius:50%;animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
.done{color:#1a7f37;font-weight:700;font-size:16px;margin-top:18px;opacity:0;transition:opacity .3s}.done.on{opacity:1}
.shot{position:absolute;left:640px;top:300px;width:292px;height:186px;border-radius:10px;overflow:hidden;background:#f1f5f9;box-shadow:0 20px 50px #000a;opacity:0;transform:translateY(16px);transition:opacity .45s,transform .45s}
.shot.on{opacity:1;transform:none}
.nav{height:30px;background:#4f46e5;color:#fff;font-weight:700;font-size:12px;display:flex;align-items:center;justify-content:space-between;padding:0 10px}
.kpis{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:10px}
.kpi{background:#fff;border-radius:6px;padding:8px}.kpi i{display:block;font-style:normal;color:#64748b;font-size:10px}.kpi b{font-size:18px;color:#0f172a}
.rows{padding:0 10px}.rows div{height:10px;background:#e2e8f0;border-radius:3px;margin-bottom:7px}
.cap{position:absolute;left:28px;bottom:6px;color:#8b949e;font-size:11px}
.badge{position:absolute;right:28px;top:28px;padding:7px 12px;border-radius:999px;background:#56d36422;color:#56d364;font:600 13px Inter,system-ui,sans-serif;border:1px solid #56d36455;opacity:0;transition:opacity .4s}.badge.on{opacity:1}
</style></head><body>
<div class="term"><div class="bar"><span class="dot" style="background:#ff5f57"></span><span class="dot" style="background:#febc2e"></span><span class="dot" style="background:#28c840"></span><span style="margin-left:8px">AI agent</span></div>
<div class="body" id="log"></div></div>
<div class="popup" id="pop"><div class="ptitle">🔐 Screenshot the Acme CRM dashboard</div>
<div class="sso"><div class="logo">Acme <span>SSO</span></div><div class="sub">Sign in to continue to Acme CRM</div>
<label>Email</label><div class="input" id="email"></div>
<label>Password</label><div class="input" id="pass"></div>
<div class="btn" id="btn">Sign in</div></div>
<div class="mfa" id="mfa"><div class="phone">📱</div><div style="font-weight:700;color:#0b1220">Approve the sign-in</div><div class="sub" style="margin-top:6px">We sent a request to your phone</div><div class="spin" id="spin"></div><div class="done" id="done">✓ Signed in</div></div></div>
<div class="shot" id="shot"><div class="nav"><span>Acme CRM</span><span>alice</span></div><div class="kpis"><div class="kpi"><i>Open deals</i><b>42</b></div><div class="kpi"><i>Won this month</i><b>$18.4k</b></div></div><div class="rows"><div></div><div style="width:80%"></div><div style="width:65%"></div></div></div>
<div class="badge" id="badge">next run: 40 ms · no window</div>
<div class="cap">Simulated recording · demo app</div>
<script>
const log = document.getElementById('log');
const $ = (id) => document.getElementById(id);
const add = (html, cls) => { const d = document.createElement('div'); d.className = 'line ' + (cls || ''); d.innerHTML = html; log.appendChild(d); requestAnimationFrame(() => requestAnimationFrame(() => d.classList.add('on'))); return d; };
const type = (el, text, every, mask) => new Promise((done) => { let i = 0; el.classList.add('focus'); const t = setInterval(() => { i++; el.innerHTML = (mask ? '•'.repeat(i) : text.slice(0, i)) + '<span class="caret"></span>'; if (i >= text.length) { clearInterval(t); setTimeout(() => { el.innerHTML = mask ? '•'.repeat(i) : text; el.classList.remove('focus'); done(); }, 200); } }, every); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  await wait(500);
  add('<span class="you">you &gt;</span> Take a screenshot of my Acme CRM dashboard.');
  await wait(1100);
  add('<span class="agent">agent &gt;</span> Signing in with AnySSO first.');
  await wait(800);
  add('<b>Bash</b> anysso login https://crm.acme.com/app \\\\\\n       --title "Screenshot the Acme CRM dashboard" --json', 'cmd');
  await wait(900);
  add('<span class="agent">agent &gt;</span> A login window is open. Please sign in there.');
  $('pop').classList.add('on');
  await wait(700);
  await type($('email'), 'alice@acme.com', 70);
  await type($('pass'), 'xxxxxxxxxx', 60, true);
  $('btn').classList.add('press'); await wait(160); $('btn').classList.remove('press');
  await wait(250);
  $('mfa').classList.add('on');
  await wait(1700);
  $('spin').style.display = 'none'; $('done').classList.add('on');
  await wait(900);
  $('pop').classList.add('off');
  await wait(500);
  add('{ <span class="k">"schema"</span>: <span class="v">"anysso.login/1"</span>, <span class="ok">"ok": true</span>,\\n  <span class="k">"method"</span>: <span class="v">"window"</span>, <span class="k">"kind"</span>: <span class="v">"cookie"</span>,\\n  <span class="k">"files"</span>: { <span class="k">"state"</span>: <span class="v">"~/.anysso/sessions/…/state.json"</span> } }', 'json');
  await wait(1200);
  add('<b>Bash</b> playwright screenshot --load-storage=… dashboard.png', 'cmd');
  await wait(900);
  $('shot').classList.add('on');
  add('<span class="agent">agent &gt;</span> Done. The dashboard is in dashboard.png.');
  await wait(1100);
  $('badge').classList.add('on');
})();
</script></body></html>`;

/** Records the simulated login-window flow and writes it as a GIF next to the other media. */
async function main() {
  const html = path.join(tmp, 'window.html');
  fs.writeFileSync(html, PAGE);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: tmp, size: { width: W, height: H } } });
  const page = await ctx.newPage();
  await page.goto('file://' + html);
  await page.waitForTimeout(LENGTH_MS);
  const video = page.video();
  await ctx.close();
  await browser.close();
  const webm = await video.path();
  const pal = path.join(tmp, 'pal.png');
  const gif = path.join(MEDIA, 'login-window.gif');
  const vf = 'fps=12,scale=960:-1:flags=lanczos';
  execFileSync(FFMPEG, ['-y', '-i', webm, '-vf', `${vf},palettegen=max_colors=96`, pal], { stdio: 'ignore' });
  execFileSync(FFMPEG, ['-y', '-i', webm, '-i', pal, '-lavfi', `${vf}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4`, '-loop', '0', gif], { stdio: 'ignore' });
  console.log(gif, (fs.statSync(gif).size / 1024).toFixed(0) + ' KB');
  fs.rmSync(tmp, { recursive: true, force: true });
}

main().catch((e) => { console.error(e); process.exit(1); });
