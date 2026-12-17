// Cliente CDP mínimo (sem dependências): um Chrome sem tela por jogador, como dois PCs separados.
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';
export { sleep };

export async function chrome(porta) {
  const proc = spawn('google-chrome', ['--headless=new', `--remote-debugging-port=${porta}`, '--no-first-run', '--no-default-browser-check',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required',
    '--user-data-dir=/tmp/chrome-gincana-' + porta, 'about:blank'], { stdio: 'ignore' });
  let ver;
  for (let i = 0; i < 150; i++) { try { ver = await (await fetch(`http://127.0.0.1:${porta}/json/version`)).json(); break; } catch { await sleep(200); } }
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const pend = new Map(); const handlers = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { const { ok, ko } = pend.get(m.id); pend.delete(m.id); m.error ? ko(new Error(m.error.message)) : ok(m.result); }
    else handlers.forEach((h) => h(m));
  });
  const send = (method, params = {}, sessionId) => new Promise((ok, ko) => { const i = ++id; pend.set(i, { ok, ko }); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  return { proc, send, on: (h) => handlers.push(h), fecha: () => { try { ws.close(); } catch {} proc.kill('SIGKILL'); } };
}

export async function pagina(b, { w = 800, h = 500 } = {}) {
  const { targetId } = await b.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await b.send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => b.send(m, p, sessionId);
  const P = { s, erros: [], log: [], bytes: 0 };
  b.on((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.consoleAPICalled') { const t = m.params.args.map((a) => a.value ?? a.description).join(' '); P.log.push(t); if (m.params.type === 'error') P.erros.push(t); }
    if (m.method === 'Runtime.exceptionThrown') P.erros.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === 'Network.loadingFinished') P.bytes += m.params.encodedDataLength;
  });
  await s('Runtime.enable'); await s('Network.enable'); await s('Page.enable');
  await s('Network.setCacheDisabled', { cacheDisabled: true });
  await s('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  P.eval = async (expr) => { const r = await s('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  P.goto = async (url) => { await s('Page.navigate', { url }); for (let i = 0; i < 200; i++) { await sleep(100); try { if (await P.eval('document.readyState') === 'complete') break; } catch {} } };
  P.foto = async (arq) => { const r = await s('Page.captureScreenshot', { format: 'png' }); writeFileSync(arq, Buffer.from(r.data, 'base64')); };
  P.espera = async (expr, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await P.eval(expr); if (v) return v; } catch {} await sleep(100); } throw new Error('timeout: ' + expr); };
  P.g = (expr) => P.eval(`window.gincana.${expr}`);
  return P;
}
