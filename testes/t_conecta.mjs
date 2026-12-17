// Repete só a conexão N vezes (sala nova a cada vez) e mede o tempo e a taxa de sucesso.
// Uso: node testes/t_conecta.mjs [url] [vezes]
import { chrome, pagina, sleep } from './cdp.mjs';
import { writeFileSync } from 'node:fs';
const URL0 = process.argv[2] || 'http://127.0.0.1:8090/';
const N = Number(process.argv[3] || 5);
const cA = await chrome(9351), cB = await chrome(9352);
const A = await pagina(cA, { w: 320, h: 200 }), B = await pagina(cB, { w: 320, h: 200 });
const res = [];
for (let i = 0; i < N; i++) {
  const r = { tentativa: i + 1 };
  try {
    await A.goto(URL0); await B.goto(URL0);
    await A.espera('window.gincana && window.gincana.pronto'); await B.espera('window.gincana && window.gincana.pronto');
    await A.g("criar('Ana')");
    const t0 = Date.now();
    r.sala = await A.espera('window.gincana.estado() && window.gincana.estado().conectado && window.gincana.estado().painel.sala', 15000);
    r.salaMs = Date.now() - t0;
    r.sinal = (await A.g('estado()')).painel.sinal;
    const t1 = Date.now();
    await B.g(`entrar('Beto', '${r.sala}')`);
    await B.espera('(window.gincana.estado() && window.gincana.estado().conectado) || (window.gincana.erro() && !window.gincana.erro().startsWith("Procurando"))', 30000);
    const e = await B.g('estado()');
    r.ok = !!(e && e.conectado);
    r.entrarMs = Date.now() - t1;
    if (!r.ok) r.erro = await B.g('erro()');
    else { await A.espera('window.gincana.estado().jogadores.length === 2', 8000); r.tipo = (await B.g('estado()')).painel.linhas[0].tipo; }
  } catch (e) { r.ok = false; r.erro = String(e.message || e); try { r.erroB = await B.g('erro()'); } catch {} }
  console.log(JSON.stringify(r));
  res.push(r);
  await sleep(500);
}
cA.fecha(); cB.fecha();
const ok = res.filter((r) => r.ok).length;
console.log(`${ok} de ${N} conectaram`);
writeFileSync('testes/resultados_conecta.json', JSON.stringify({ url: URL0, quando: new Date().toISOString(), res }, null, 2));
