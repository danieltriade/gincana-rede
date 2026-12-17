// Trava de credenciais: falha (código 1) se achar algo com cara de senha, chave ou token
// nos arquivos que vão para o repositório público ou para o site.
// Lição do Bate-Casca: a senha do TURN da Metered escapou no código público.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';

const PADROES = [
  [/turns?:[^\s'"]+[\s\S]{0,200}?credential\s*[:=]\s*['"][^'"]{4,}['"]/i, 'servidor TURN com senha fixa'],
  [/credential\s*[:=]\s*['"][A-Za-z0-9+/=_-]{8,}['"]/i, 'campo credential com valor'],
  [/(api[_-]?key|apikey|secret|token|senha|password)\s*[:=]\s*['"][A-Za-z0-9+/=_.-]{12,}['"]/i, 'chave, token ou senha no código'],
  [/[?&](apiKey|api_key|key|token)=[A-Za-z0-9_-]{16,}/, 'chave em URL'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'token do GitHub'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'chave da AWS'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'chave privada'],
  [/\bsk_(live|test)_[A-Za-z0-9]{16,}/, 'chave secreta de pagamento'],
  [/metered\.(ca|live)\/api\/v1\/turn\/credentials\?apiKey=/i, 'API da Metered com chave'],
  [/rtc\.live\.cloudflare\.com\/v1\/turn\/keys\/[A-Za-z0-9]{16,}/i, 'chave de TURN da Cloudflare'],
];
const TEXTO = new Set(['.js', '.mjs', '.ts', '.json', '.html', '.css', '.md', '.txt', '.yml', '.yaml', '.map', '.toml', '']);
const IGNORA = new Set(['node_modules', '.git']);
let achados = 0;

function varre(p) {
  if (!existsSync(p)) return;
  const st = statSync(p);
  if (st.isDirectory()) {
    for (const f of readdirSync(p)) if (!IGNORA.has(f)) varre(join(p, f));
    return;
  }
  if (!TEXTO.has(extname(p)) || st.size > 20_000_000) return;
  if (p.endsWith('trava-credenciais.mjs')) return;
  const s = readFileSync(p, 'utf8');
  for (const [re, nome] of PADROES) {
    const m = s.match(re);
    if (m) {
      achados++;
      console.error(`TRAVA: ${nome} em ${p}: "${m[0].slice(0, 60)}..."`);
    }
  }
}

const alvos = process.argv.slice(2);
for (const a of alvos.length ? alvos : ['.']) varre(a);
if (achados) {
  console.error(`\n${achados} possível(is) credencial(is). Nada de senha no código público: use os segredos do servidor.`);
  process.exit(1);
}
console.log(`Trava de credenciais: nada encontrado em ${alvos.join(', ') || '.'}.`);
