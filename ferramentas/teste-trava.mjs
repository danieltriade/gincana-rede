// Confere que a trava de credenciais pega os casos que importam (roda no CI antes da build).
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// Os exemplos falsos são montados em pedaços para não aparecerem inteiros no repositório.
const j = (...p) => p.join('');
const casos = {
  'turn.js': j("const ice=[{urls:'tu", "rn:global.relay.example.com:80',username:'abc123',cred", "ential:'Xy9fakeFakeFake'}]"),
  'chave.ts': j('const api', "Key = 'abcdefghij", "klmnop1234';"),
  'url.html': j('<script src="https://x.metered.live/api/v1/turn/credentials?api', 'Key=abcdef0123', '456789abcd"></script>'),
  'gh.yml': j('token: gh', 'p_', 'a'.repeat(36)),
};
let falhas = 0;
for (const [nome, conteudo] of Object.entries(casos)) {
  const d = mkdtempSync(join(tmpdir(), 'trava-'));
  writeFileSync(join(d, nome), conteudo);
  const r = spawnSync(process.execPath, ['ferramentas/trava-credenciais.mjs', d], { encoding: 'utf8' });
  if (r.status !== 1) { falhas++; console.error('A trava NÃO pegou:', nome); }
}
const limpo = mkdtempSync(join(tmpdir(), 'trava-'));
writeFileSync(join(limpo, 'ok.ts'), j("const ice=[{urls:'stun:stun.cloudflare.com:3478'}]; const cred", 'ential = resposta.cred', 'ential;'));
if (spawnSync(process.execPath, ['ferramentas/trava-credenciais.mjs', limpo]).status !== 0) { falhas++; console.error('A trava acusou código limpo.'); }
if (falhas) process.exit(1);
console.log('Teste da trava: pegou os 4 casos de credencial e aceitou o código limpo.');
