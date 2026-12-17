// Entrada do protótipo: menu, controles, avisos, painel F3 e ponte de teste.
import RAPIER from '@dimforge/rapier3d-compat';
import { carregaDados, type Dados } from './jogo/dados';
import { Jogo } from './jogo/jogo';
import { SinalMqtt, SinalWorker, type Sinal } from './rede/sinal';
import { obtemIce } from './rede/conexao';

// Servidor de salas (Worker). Sem ele, a sinalização usa corretores MQTT públicos e não há relay.
// ?salas=mqtt força o caminho antigo; ?relay=1 pula a conexão direta; ?turn=forcar só aceita TURN.
const SALAS_URL: string = import.meta.env.VITE_SALAS_URL ?? '';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const ALFABETO = 'BCDFGHJKLMNPQRSTVWXZ23456789';
const params = new URLSearchParams(location.search);

let dados: Dados;
let jogo: Jogo | null = null;
const teclas = new Set<string>();
let cargaIni = 0;

function novoCodigo() {
  const a = new Uint32Array(4);
  crypto.getRandomValues(a);
  return [...a].map((n) => ALFABETO[n % ALFABETO.length]).join('');
}

function aviso(txt: string) {
  const el = document.createElement('div');
  el.textContent = txt;
  $('avisos').appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

function erro(txt: string) {
  $('erro').textContent = txt;
}

function redeSimulada() {
  return {
    atrasoMs: Number(params.get('atraso') ?? 0),
    variacaoMs: Number(params.get('variacao') ?? 0),
    perda: Number(params.get('perda') ?? 0) / 100,
  };
}

async function comeca(papel: 'anfitriao' | 'convidado', sala: string) {
  const nome = ($('nome') as HTMLInputElement).value.trim() || (papel === 'anfitriao' ? 'Anfitrião' : 'Convidado');
  localStorage.setItem('gincana_nome', nome);
  erro('');
  ($('criar') as HTMLButtonElement).disabled = true;
  ($('entrar') as HTMLButtonElement).disabled = true;
  erro(papel === 'anfitriao' ? 'Abrindo a sala...' : 'Procurando a sala...');
  const meuId = papel === 'anfitriao' ? 'anfitriao' : 'c' + Math.random().toString(36).slice(2, 10);
  const usaWorker = !!SALAS_URL && params.get('salas') !== 'mqtt';
  const sinal: Sinal = usaWorker ? new SinalWorker(meuId, SALAS_URL) : new SinalMqtt(meuId);
  const j = new Jogo(dados, papel, sala, nome, sinal, $('tela') as HTMLCanvasElement, {
    aviso,
    conectado: () => {
      $('menu').classList.add('oculto');
      for (const id of ['sala', 'hud', 'mira', 'ajuda', 'clique']) $(id).classList.remove('oculto');
      $('codigoSala').textContent = sala;
      if (papel === 'convidado') $('copiar').classList.add('oculto');
      history.replaceState(null, '', `?sala=${sala}` + extrasUrl());
    },
    fim: (motivo) => {
      jogo = null;
      document.exitPointerLock?.();
      for (const id of ['sala', 'hud', 'mira', 'ajuda', 'clique', 'f3']) $(id).classList.add('oculto');
      $('menu').classList.remove('oculto');
      ($('criar') as HTMLButtonElement).disabled = false;
      ($('entrar') as HTMLButtonElement).disabled = false;
      erro(motivo);
    },
  });
  j.sim = redeSimulada();
  j.forcarRelay = params.get('relay') === '1';
  j.ice = await obtemIce(usaWorker ? SALAS_URL : '', params.get('turn') === 'forcar');
  jogo = j;
  try {
    if (papel === 'anfitriao') await j.comecaAnfitriao();
    else await j.comecaConvidado();
  } catch (e) {
    jogo = null;
    j.sinal.sair();
    ($('criar') as HTMLButtonElement).disabled = false;
    ($('entrar') as HTMLButtonElement).disabled = false;
    const msg = e instanceof Error ? e.message : String(e);
    erro(msg.startsWith('timeout') || msg.startsWith('erro') ? 'Não consegui falar com o servidor de salas. Tente de novo em instantes.' : msg);
  }
}

function extrasUrl() {
  const x = new URLSearchParams();
  for (const k of ['atraso', 'variacao', 'perda', 'f3', 'salas']) if (params.has(k)) x.set(k, params.get(k)!);
  const s = x.toString();
  return s ? '&' + s : '';
}

// ---------------- controles ----------------

function atualizaCmd() {
  if (!jogo) return;
  const c = jogo.cmd;
  c.frente = (teclas.has('KeyW') ? 1 : 0) - (teclas.has('KeyS') ? 1 : 0);
  c.lado = (teclas.has('KeyD') ? 1 : 0) - (teclas.has('KeyA') ? 1 : 0);
  c.correr = teclas.has('ShiftLeft') || teclas.has('ShiftRight');
}

addEventListener('keydown', (e) => {
  if (e.code === 'F3') {
    e.preventDefault();
    $('f3').classList.toggle('oculto');
    return;
  }
  if (!jogo || document.activeElement instanceof HTMLInputElement) return;
  teclas.add(e.code);
  if (e.code === 'Space') {
    jogo.cmd.pular = true;
    e.preventDefault();
  }
  if (e.code === 'KeyR' && !e.repeat) jogo.reinicia();
  atualizaCmd();
});
addEventListener('keyup', (e) => {
  teclas.delete(e.code);
  atualizaCmd();
});
addEventListener('blur', () => {
  teclas.clear();
  atualizaCmd();
});

const tela = $('tela');
tela.addEventListener('click', () => {
  if (jogo && document.pointerLockElement !== tela) tela.requestPointerLock?.();
});
document.addEventListener('pointerlockchange', () => {
  $('clique').classList.toggle('oculto', document.pointerLockElement === tela || !jogo);
});
addEventListener('mousemove', (e) => {
  if (!jogo || document.pointerLockElement !== tela) return;
  jogo.camYaw -= e.movementX * 0.0025;
  jogo.camPitch = Math.max(-1.0, Math.min(0.55, jogo.camPitch - e.movementY * 0.0025));
});
addEventListener('mousedown', (e) => {
  if (!jogo || document.pointerLockElement !== tela) return;
  if (e.button === 0) jogo.tentaPegar();
  if (e.button === 2 && jogo.pegando !== 255) {
    cargaIni = performance.now();
    $('carga').style.display = 'block';
  }
});
addEventListener('mouseup', (e) => {
  if (!jogo) return;
  if (e.button === 0) jogo.solta();
  if (e.button === 2 && cargaIni) {
    jogo.arremessa((performance.now() - cargaIni) / 1000 / dados.arremesso.carga_s);
    cargaIni = 0;
    $('carga').style.display = 'none';
  }
});
addEventListener('contextmenu', (e) => e.preventDefault());

// ---------------- HUD e painel F3 ----------------

setInterval(() => {
  if (cargaIni) ($('carga').firstElementChild as HTMLElement).style.width = `${Math.min(100, ((performance.now() - cargaIni) / 10 / dados.arremesso.carga_s))}%`;
  if (!jogo) return;
  const s = Math.ceil(jogo.relogio);
  $('relogio').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const total = dados.prova.palmas.length;
  $('palmas').textContent = jogo.fase === 1 ? `Entregue! ${jogo.palmas} de ${total} palmas` : jogo.fase === 2 ? `Tempo! ${jogo.palmas} de ${total} palmas` : `Na marca: ${jogo.palmas} de ${total}`;
  if (!$('f3').classList.contains('oculto')) {
    const p = jogo.painel();
    const l: string[] = [];
    l.push(`PAINEL DE REDE (F3)`);
    l.push(`papel      ${p.papel}`);
    l.push(`sala       ${p.sala}   sinalização: ${p.sinal || '-'}   TURN: ${p.turn}`);
    l.push(`fps        ${p.fps.toFixed(0)}   física ${p.passoMs.toFixed(2)} ms/passo`);
    l.push(`objetos    ${p.objetosAcordados} se mexendo`);
    l.push(`estado     ${p.estadoHz}/s   interpolação ${p.interpMs} ms`);
    if (p.sim.atrasoMs || p.sim.perda) l.push(`SIMULADO   +${p.sim.atrasoMs}±${p.sim.variacaoMs} ms, ${(p.sim.perda * 100).toFixed(0)}% perda (saída)`);
    if (p.linhas.length === 0) l.push(`\n(ninguém conectado ainda)`);
    for (const x of p.linhas) {
      l.push(``);
      l.push(`${x.quem}`);
      l.push(`  conexão  ${x.tipo}`);
      l.push(`  ping     ${x.rtt.toFixed(0)} ms`);
      l.push(`  banda    envia ${x.envio.toFixed(1)} / recebe ${x.recebe.toFixed(1)} kbit/s`);
      l.push(`  perda    ${x.perda.toFixed(1)}% (chegando)`);
    }
    $('f3').textContent = l.join('\n');
  }
}, 250);

$('copiar').addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}?sala=${$('codigoSala').textContent}`;
  try {
    await navigator.clipboard.writeText(url);
    aviso('Link copiado. Mande para o seu amigo.');
  } catch {
    prompt('Copie o link:', url);
  }
});

// ---------------- ponte de teste (usada pelos testes automáticos) ----------------

declare global {
  interface Window {
    gincana: unknown;
  }
}
window.gincana = {
  pronto: false,
  estado: () => jogo?.estadoTeste() ?? null,
  criar: (nome: string) => {
    ($('nome') as HTMLInputElement).value = nome;
    comeca('anfitriao', novoCodigo());
  },
  entrar: (nome: string, sala: string) => {
    ($('nome') as HTMLInputElement).value = nome;
    comeca('convidado', sala.toUpperCase());
  },
  erro: () => $('erro').textContent,
  mover: (frente: number, lado: number, correr = false) => void (jogo && Object.assign(jogo.cmd, { frente, lado, correr })),
  olhar: (yaw: number, pitch: number) => void (jogo && Object.assign(jogo, { camYaw: yaw, camPitch: pitch })),
  pular: () => void (jogo && (jogo.cmd.pular = true)),
  teleporta: (x: number, y: number, z: number) => jogo?.eu.teleporta([x, y, z]),
  pegar: (obj: number, local: [number, number, number] = [0, 0, 0]) => jogo?.pegaObj(obj, local),
  pegarMira: () => jogo?.tentaPegar() ?? false,
  soltar: () => jogo?.solta(),
  arremessar: (f: number) => jogo?.arremessa(f),
  reiniciar: () => jogo?.reinicia(),
  colocar: (obj: number, x: number, y: number, z: number) => {
    // só no anfitrião, só para teste da pontuação
    const o = jogo?.papel === 'anfitriao' ? jogo.mundo.objs[obj] : null;
    if (!o) return false;
    o.corpo.setTranslation({ x, y, z }, true);
    o.corpo.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    o.corpo.setLinvel({ x: 0, y: 0, z: 0 }, true);
    o.corpo.setAngvel({ x: 0, y: 0, z: 0 }, true);
    return true;
  },
  rede: (atrasoMs: number, variacaoMs: number, perdaPct: number) => void (jogo && Object.assign(jogo.sim, { atrasoMs, variacaoMs, perda: perdaPct / 100 })),
  f3: () => $('f3').textContent,
};

// ---------------- início ----------------

(async () => {
  try {
    await RAPIER.init();
    dados = await carregaDados();
  } catch (e) {
    erro('Falha ao carregar: ' + (e instanceof Error ? e.message : e));
    return;
  }
  ($('nome') as HTMLInputElement).value = localStorage.getItem('gincana_nome') ?? '';
  const sala = (params.get('sala') ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  if (sala) ($('codigo') as HTMLInputElement).value = sala;
  if (params.has('f3')) $('f3').classList.remove('oculto');
  $('criar').addEventListener('click', () => comeca('anfitriao', novoCodigo()));
  $('entrar').addEventListener('click', () => {
    const c = ($('codigo') as HTMLInputElement).value.trim().toUpperCase();
    if (c.length !== 4) return erro('O código tem 4 letras ou números.');
    comeca('convidado', c);
  });
  (window.gincana as { pronto: boolean }).pronto = true;
})();
