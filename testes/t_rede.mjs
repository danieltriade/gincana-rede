// Teste de rede: dois Chrome separados (dois "PCs"), um cria a sala, o outro entra pelo código.
// Uso: node testes/t_rede.mjs [url] [extras da URL, ex. "atraso=75&variacao=20&perda=5"]
import { chrome, pagina, sleep } from './cdp.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';

const URL0 = process.argv[2] || 'http://127.0.0.1:8090/';
const EXTRA = process.argv[3] || '';
const tag = EXTRA ? 'sim' : 'limpo';
mkdirSync('testes/prints', { recursive: true });
const res = { url: URL0, extra: EXTRA, quando: new Date().toISOString(), casos: [] };
const caso = (nome, ok, info = {}) => { res.casos.push({ nome, ok, ...info }); console.log((ok ? 'PASSOU ' : 'FALHOU ') + nome, JSON.stringify(info)); };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const cA = await chrome(9341);
const cB = await chrome(9342);
try {
  const A = await pagina(cA);
  const B = await pagina(cB);
  const q = EXTRA ? '?f3&' + EXTRA : '?f3';
  await A.goto(URL0 + q);
  await A.espera('window.gincana && window.gincana.pronto');
  await A.g("criar('Ana')");
  const sala = await A.espera('window.gincana.estado() && window.gincana.estado().conectado && window.gincana.estado().painel.sala');
  caso('anfitrião abriu sala', !!sala, { sala, sinal: (await A.g('estado()')).painel.sinal });

  await B.goto(URL0 + q + '&sala=' + sala);
  await B.espera('window.gincana && window.gincana.pronto');
  const t0 = Date.now();
  await B.g(`entrar('Beto', '${sala}')`);
  await B.espera('window.gincana.estado() && window.gincana.estado().conectado', 30000).catch(async () => { throw new Error('convidado não entrou: ' + (await B.g('erro()'))); });
  const tConn = Date.now() - t0;
  await A.espera('window.gincana.estado().jogadores.length === 2', 10000);
  await B.espera('window.gincana.estado().jogadores.length === 2', 10000);
  await sleep(2500);
  const eA = await A.g('estado()');
  const eB = await B.g('estado()');
  caso('convidado conectou e os dois se veem', eA.jogadores.length === 2 && eB.jogadores.length === 2, { ms: tConn, tipoA: eA.painel.linhas[0]?.tipo, tipoB: eB.painel.linhas[0]?.tipo, slotB: eB.slot });

  // 1. empurrar a caixa (objeto 3, caixa1 em -5.5, 0.3, -6.0)
  const c0 = (await A.g('estado()')).objetos[3].p;
  await B.g('teleporta(-5.5, 1.0, -7.3)');
  await B.g('olhar(0, -0.25)');
  await sleep(400);
  await B.g('mover(1, 0)');
  await sleep(1500);
  await B.g('mover(0, 0)');
  await sleep(1200);
  const c1 = (await A.g('estado()')).objetos[3].p;
  const c1b = (await B.g('estado()')).objetos[3].p;
  caso('convidado empurra a caixa (anfitrião vê)', c1[2] - c0[2] > 0.5, { antes: c0, depois: c1, noConvidado: c1b, diferenca: +dist(c1, c1b).toFixed(3) });

  // 2. segurar sozinho o abajur (objeto 2): vira dono temporário, sem atraso no próprio PC
  await B.g('teleporta(0, 1.0, -7.6)');
  await B.g('olhar(0, 0.1)');
  await sleep(600);
  await B.g('pegar(2, [0, 0.4, 0])');
  await B.espera('window.gincana.estado().meuDono === 2', 5000).catch(() => {});
  const donoB = (await B.g('estado()')).meuDono;
  const donoA = (await A.g('estado()')).objetos[2].dono;
  caso('segurando sozinho vira dono do objeto', donoB === 2 && donoA === eB.slot, { donoNoConvidado: donoB, donoNoAnfitriao: donoA });
  await B.g('mover(0, 1)');
  const atrasos = [];
  for (let i = 0; i < 12; i++) {
    await sleep(100);
    const sB = await B.g('estado()');
    const sA = await A.g('estado()');
    atrasos.push({ maoObjB: +dist(sB.eu, sB.objetos[2].p).toFixed(2), BxA: +dist(sB.objetos[2].p, sA.objetos[2].p).toFixed(2) });
  }
  await B.g('mover(0, 0)');
  await sleep(800);
  const sB2 = await B.g('estado()');
  const sA2 = await A.g('estado()');
  caso('abajur segue o convidado e o anfitrião acompanha', dist(sB2.objetos[2].p, sA2.objetos[2].p) < 0.15 && dist(sB2.eu, sB2.objetos[2].p) < 1.6, { amostras: atrasos, final: +dist(sB2.objetos[2].p, sA2.objetos[2].p).toFixed(3) });
  await B.foto(`testes/prints/${tag}_convidado_segurando.png`);
  await A.foto(`testes/prints/${tag}_anfitriao_ve_convidado_segurando.png`);
  await B.g('soltar()');
  await sleep(1500);
  const sA3 = await A.g('estado()');
  caso('soltou: volta para o anfitrião', sA3.objetos[2].dono === 0 && (await B.g('estado()')).meuDono === -1, { quebrado: sA3.objetos[2].quebrado, p: sA3.objetos[2].p });

  // 3. sofá (objeto 0, em -3.2, 0.6, -3.8): um sozinho não levanta; os dois juntos levantam
  await A.g('reiniciar()');
  await sleep(1500);
  const s0 = (await A.g('estado()')).objetos[0].p;
  await B.g('teleporta(-4.6, 1.0, -3.8)');
  await B.g(`olhar(${Math.PI / 2}, 0.5)`);
  await sleep(500);
  await B.g('pegar(0, [-0.9, 0.1, 0])');
  await sleep(2500);
  const s1 = (await A.g('estado()')).objetos[0];
  // ponta oposta à mão (local x = +0.9, base do sofá): continua no chão se ele só levantou uma ponta
  const gira = (q, v) => { const [x, y, z, w] = q; const ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2]; return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x]; };
  const ponta = gira(s1.q, [0.9, -0.4, 0]);
  const yPonta = s1.p[1] + ponta[1];
  caso('um sozinho só levanta uma ponta do sofá', yPonta < 0.2, { yCentro: +s1.p[1].toFixed(2), yPontaOposta: +yPonta.toFixed(2), dono: s1.dono });
  await A.g('teleporta(-1.8, 1.0, -3.8)');
  await A.g(`olhar(${-Math.PI / 2}, 0.5)`);
  await sleep(500);
  await A.g('pegar(0, [0.9, 0.1, 0])');
  await sleep(3000);
  const s2 = (await A.g('estado()')).objetos[0];
  const s2b = (await B.g('estado()')).objetos[0];
  caso('os dois juntos levantam o sofá (anfitrião simula)', s2.p[1] - s0[1] > 0.4 && s2.dono === 0, { y0: s0[1], yAnfitriao: s2.p[1], yConvidado: s2b.p[1], dono: s2.dono });
  // andar juntos para a frente (+z) carregando
  await A.g('olhar(0, 0.5)');
  await B.g('olhar(0, 0.5)');
  await A.g('mover(1, 0)');
  await B.g('mover(1, 0)');
  await sleep(1500);
  await A.g('mover(0, 0)');
  await B.g('mover(0, 0)');
  await sleep(600);
  const s3 = (await A.g('estado()')).objetos[0];
  caso('carregam o sofá juntos andando', s3.p[2] - s2.p[2] > 1.0, { z0: s2.p[2], z1: s3.p[2], y: s3.p[1] });
  await A.foto(`testes/prints/${tag}_anfitriao_carregando_sofa.png`);
  await B.foto(`testes/prints/${tag}_convidado_carregando_sofa.png`);
  await A.g('soltar()');
  await B.g('soltar()');

  // 4. pontuação: coloca os 3 na marca (comando de teste do anfitrião)
  await A.g('colocar(0, -1.5, 0.9, 5.0)');
  await A.g('colocar(1, 1.5, 1.3, 5.0)');
  await A.g('colocar(2, 0, 1.15, 4.5)');
  await A.espera('window.gincana.estado().fase === 1', 8000).catch(() => {});
  await sleep(800);
  const fA = await A.g('estado()');
  const fB = await B.g('estado()');
  caso('pontuação: 3 na marca encerra a prova nos dois', fA.fase === 1 && fA.palmas === 3 && fB.fase === 1 && fB.palmas === 3, { anfitriao: [fA.fase, fA.palmas], convidado: [fB.fase, fB.palmas], abajurQuebrado: fA.objetos[2].quebrado, pos: fA.objetos.slice(0, 3).map((o) => o.p.map((v) => +v.toFixed(2))), jogadores: fA.jogadores });

  // 5. banda e painel
  await sleep(1500);
  const pA = (await A.g('estado()')).painel;
  const pB = (await B.g('estado()')).painel;
  const lA = pA.linhas[0], lB = pB.linhas[0];
  caso('banda abaixo de 150 kbit/s por jogador', lA.envio < 150 && lB.envio < 150 && lB.recebe < 150, { anfitriaoEnvia: +lA.envio.toFixed(1), convidadoEnvia: +lB.envio.toFixed(1), ping: +lB.rtt.toFixed(0), perdaChegandoNoConvidado: +lB.perda.toFixed(1), fpsA: +pA.fps.toFixed(0), fpsB: +pB.fps.toFixed(0), fisicaMsA: +pA.passoMs.toFixed(2) });
  res.f3_anfitriao = await A.g('f3()');
  res.f3_convidado = await B.g('f3()');
  await A.foto(`testes/prints/${tag}_anfitriao_f3.png`);
  await B.foto(`testes/prints/${tag}_convidado_f3.png`);

  // 6. saída do anfitrião avisa o convidado
  await A.eval('location.reload()');
  await B.espera("document.getElementById('erro').textContent.length > 0 && !document.getElementById('menu').classList.contains('oculto')", 15000).catch(() => {});
  const msgB = await B.g('erro()');
  caso('anfitrião saiu: convidado volta ao menu com aviso', msgB.includes('anfitrião'), { msg: msgB });

  caso('sem erros de console', A.erros.length === 0 && B.erros.length === 0, { A: A.erros.slice(0, 5), B: B.erros.slice(0, 5) });
  res.bytesCarregados = B.bytes;
} catch (e) {
  caso('execução', false, { erro: String(e.stack || e) });
} finally {
  cA.fecha();
  cB.fecha();
}
const ok = res.casos.filter((c) => c.ok).length;
console.log(`\n${ok} de ${res.casos.length} passaram`);
writeFileSync(`testes/resultados_${tag}.json`, JSON.stringify(res, null, 2));
process.exit(ok === res.casos.length ? 0 : 1);
