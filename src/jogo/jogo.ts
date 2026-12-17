// Orquestra a partida: anfitrião (física de verdade) ou convidado (manda entrada, recebe estado).
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { Conexao, ConexaoRelay, STUN_PUBLICO, type ConfigIce, type RedeSimulada, type TipoConexao, type Transporte } from '../rede/conexao';
import {
  T_ENTRADA, T_ESTADO, T_PING, T_PONG,
  codificaEntrada, codificaEstado, codificaPing, decodificaEntrada, decodificaEstado, lePing,
  type Entrada, type Estado, type EstadoJogador,
} from '../rede/protocolo';
import { temRelay, type Sinal, type MsgSinal } from '../rede/sinal';
import { criaTicker } from '../ticker';
import type { Dados, V3 } from './dados';
import { G_CENARIO, G_JOG, G_OBJ, Mundo, grupos, inversoLocal, type Obj, type Pose } from './mundo';
import { Personagem, type Comandos } from './personagem';
import { Render, type VistaJogador } from './render';

const NADA = 255;
const ID_ANFITRIAO = 'anfitriao';
const MAX_JOGADORES = 4;

type Remoto = {
  slot: number;
  nome: string;
  idSinal: string;
  con: Transporte;
  desiste?: number;
  entrada: Entrada | null;
  corpo: RAPIER.RigidBody | null; // empurrador cinemático (só no anfitrião)
  vis: V3; // posição suavizada para desenhar
  yawVis: number;
  ultSeq: number;
  recebidos: number;
  perdidos: number;
  perdaPct: number;
  janela: { r: number; p: number };
  ignorarObj: number; // obj que o anfitrião mandou soltar; ignora até a entrada mostrar que soltou
  donoEstado: Entrada['dono'] | null;
};

export type Painel = {
  papel: string;
  sala: string;
  sinal: string;
  turn: string;
  linhas: { quem: string; tipo: TipoConexao; rtt: number; envio: number; recebe: number; perda: number }[];
  fps: number;
  passoMs: number;
  objetosAcordados: number;
  interpMs: number;
  sim: RedeSimulada;
  estadoHz: number;
};

export type Eventos = {
  aviso: (txt: string) => void;
  fim: (motivo: string) => void;
  conectado: () => void;
};

export class Jogo {
  mundo: Mundo;
  render: Render;
  eu: Personagem;
  meuSlot = 0;
  nomes = new Map<number, string>();
  remotos = new Map<number, Remoto>(); // só no anfitrião
  conAnfitriao: Transporte | null = null; // só no convidado
  ice: ConfigIce = { servidores: STUN_PUBLICO, provedor: 'nenhum', soTurn: false };
  forcarRelay = false; // teste: pula a conexão direta e usa o relay do servidor de salas
  cmd: Comandos = { frente: 0, lado: 0, correr: false, pular: false };
  camYaw = 0;
  camPitch = -0.25;
  pegando = NADA;
  pontoLocal: V3 = [0, 0, 0];
  meuDono = -1; // objeto que este convidado simula (segurando sozinho)
  private soltarFinal: Entrada['dono'] | null = null;
  relogio = 0;
  palmas = 0;
  fase = 0;
  sim: RedeSimulada = { atrasoMs: 0, variacaoMs: 0, perda: 0 };
  private tick = 0;
  private seq = 0;
  private acum = 0;
  private ultTick = performance.now();
  private buffer: { t: number; e: Estado }[] = [];
  private deltas: number[] = [];
  private minDelta = 0;
  private rttMs = 0;
  private ultSeqEstado = -1;
  private perdaEstado = { r: 0, p: 0, pct: 0 };
  private vistos: { p: V3; q: [number, number, number, number]; quebrado: boolean; dono: number }[] = [];
  private erro: { p: THREE.Vector3; q: THREE.Quaternion; ativo: number }[] = [];
  private paraTicker: () => void = () => {};
  private rafId = 0;
  private fpsConta = { n: 0, t: performance.now(), fps: 0 };
  private passoMs = 0;
  private remotosVistos = new Map<number, VistaJogador>();
  private eq = new RAPIER.EventQueue(true);
  private parado = false;
  private ultQuadro = performance.now();

  constructor(
    public d: Dados,
    public papel: 'anfitriao' | 'convidado',
    public sala: string,
    public meuNome: string,
    public sinal: Sinal,
    canvas: HTMLCanvasElement,
    private ev: Eventos,
  ) {
    this.mundo = new Mundo(d, papel === 'anfitriao');
    this.render = new Render(canvas, d, this.mundo.caixas);
    this.eu = new Personagem(this.mundo, d, d.jogador.spawn[0]);
    this.relogio = d.prova.relogio_s;
    for (let i = 0; i < d.objetos.length; i++) {
      this.vistos.push({ ...this.mundo.pose(this.mundo.objs[i]), quebrado: false, dono: 0 });
      this.erro.push({ p: new THREE.Vector3(), q: new THREE.Quaternion(), ativo: 0 });
    }
    this.nomes.set(0, meuNome);
  }

  // ---------------- início ----------------

  async comecaAnfitriao() {
    this.sinal.aoReceber = (m) => this.sinalAnfitriao(m);
    await this.sinal.entrar(this.sala);
    this.inicia();
  }

  async comecaConvidado(): Promise<void> {
    await this.sinal.entrar(this.sala);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Sala não encontrada (ninguém respondeu em 12 s). Confira o código e se o anfitrião está com a sala aberta.')), 12000);
      let tAbrir: number | undefined;
      this.sinal.aoReceber = async (m) => {
        if (m.t === 'oferta') {
          clearTimeout(t);
          if (this.conAnfitriao) return; // oferta repetida
          this.meuSlot = m.slot as number;
          const sinal = this.sinal;
          const pronto = (c: Transporte) => {
            clearTimeout(tAbrir);
            this.ligaConvidado(c);
            this.inicia();
            resolve();
          };
          // Relay de reserva pelo servidor de salas (só existe com o Worker, não com MQTT).
          const vaiRelay = () => {
            if (!temRelay(sinal)) return false;
            const rel = new ConexaoRelay(this.sim, sinal, ID_ANFITRIAO, false);
            this.conAnfitriao = rel;
            rel.aoAbrir = () => pronto(rel);
            rel.aoFechar = () => this.encerra('A conexão com o anfitrião caiu ou ele saiu da sala.');
            sinal.enviar(ID_ANFITRIAO, { t: 'usarRelay' });
            tAbrir = window.setTimeout(() => {
              if (!rel.pronta) {
                rel.fecha();
                reject(new Error('Achei a sala, mas nem a conexão direta nem o retransmissor abriram. Tente de novo.'));
              }
            }, 10000);
            return true;
          };
          if (this.forcarRelay && vaiRelay()) return;
          const con = new Conexao(this.sim, false, this.ice);
          this.conAnfitriao = con;
          // Com o servidor de salas, espera 8 s pela conexão direta e cai para o relay.
          tAbrir = window.setTimeout(() => {
            if (con.pronta) return;
            con.aoFechar = () => {};
            con.fecha();
            if (vaiRelay()) return;
            reject(new Error('Achei a sala, mas a conexão direta não abriu em 15 s. Isso acontece em algumas redes (4G, Wi-Fi de empresa) e se resolve com o retransmissor, que ainda não está ligado neste link.'));
          }, temRelay(sinal) ? 8000 : 15000);
          con.aoAbrir = () => pronto(con);
          con.aoFechar = () => this.encerra('A conexão com o anfitrião caiu ou ele saiu da sala.');
          const resp = await con.respondeOferta(m.sdp as RTCSessionDescriptionInit);
          this.sinal.enviar(ID_ANFITRIAO, { t: 'resposta', sdp: resp });
        } else if (m.t === 'recusado') {
          clearTimeout(t);
          reject(new Error(m.motivo as string));
        }
      };
      this.sinal.enviar(ID_ANFITRIAO, { t: 'entrar', nome: this.meuNome, versao: this.d.versao });
    });
  }

  private inicia() {
    this.eu.teleporta(this.d.jogador.spawn[this.meuSlot % 4]);
    this.ultTick = performance.now();
    this.paraTicker = criaTicker(60, () => this.aoTick());
    const quadro = () => {
      this.desenha();
      this.rafId = requestAnimationFrame(quadro);
    };
    this.rafId = requestAnimationFrame(quadro);
    this.ev.conectado();
  }

  encerra(motivo: string) {
    if (this.parado) return;
    this.parado = true;
    this.paraTicker();
    cancelAnimationFrame(this.rafId);
    for (const r of this.remotos.values()) r.con.fecha();
    this.conAnfitriao?.fecha();
    this.sinal.sair();
    this.ev.fim(motivo);
  }

  // ---------------- anfitrião: sinalização e conexões ----------------

  private async sinalAnfitriao(m: MsgSinal) {
    if (m.t === 'entrar') {
      if (m.versao !== this.d.versao) {
        this.sinal.enviar(m.de, { t: 'recusado', motivo: 'Versões diferentes do jogo. Os dois precisam recarregar a página (Ctrl+F5).' });
        return;
      }
      for (const r of this.remotos.values()) if (r.idSinal === m.de) return; // repetido
      let slot = 1;
      while (this.remotos.has(slot) && slot < MAX_JOGADORES) slot++;
      if (slot >= MAX_JOGADORES || this.remotos.has(slot)) {
        this.sinal.enviar(m.de, { t: 'recusado', motivo: 'A sala está cheia (4 jogadores).' });
        return;
      }
      const con = new Conexao(this.sim, true, this.ice);
      const r: Remoto = {
        slot, nome: String(m.nome ?? 'Convidado').slice(0, 16), idSinal: m.de, con, entrada: null, corpo: null,
        vis: [...this.d.jogador.spawn[slot]], yawVis: 0, ultSeq: -1, recebidos: 0, perdidos: 0, perdaPct: 0,
        janela: { r: 0, p: 0 }, ignorarObj: NADA, donoEstado: null,
      };
      this.remotos.set(slot, r);
      this.ligaRemoto(r, con);
      const oferta = await con.criaOferta();
      this.sinal.enviar(m.de, { t: 'oferta', sdp: oferta, slot });
    } else if (m.t === 'resposta') {
      for (const r of this.remotos.values()) {
        if (r.idSinal === m.de && r.con instanceof Conexao && r.con.pc.signalingState === 'have-local-offer') {
          await r.con.recebeResposta(m.sdp as RTCSessionDescriptionInit);
        }
      }
    } else if (m.t === 'usarRelay') {
      // o convidado não conseguiu a conexão direta: troca para o relay do servidor de salas
      const sinal = this.sinal;
      if (!temRelay(sinal)) return;
      for (const r of this.remotos.values()) {
        if (r.idSinal !== m.de || r.con.pronta) continue;
        const velha = r.con;
        velha.aoFechar = () => {};
        velha.fecha();
        this.ligaRemoto(r, new ConexaoRelay(this.sim, sinal, r.idSinal, true));
      }
    }
  }

  private ligaRemoto(r: Remoto, con: Transporte) {
    clearTimeout(r.desiste);
    r.con = con;
    r.desiste = window.setTimeout(() => {
      if (!con.pronta) {
        con.fecha();
        this.ev.aviso(`${r.nome} tentou entrar, mas a conexão não abriu.`);
      }
    }, 20000);
    con.aoAbrir = () => {
      clearTimeout(r.desiste);
      this.criaEmpurrador(r);
      this.nomes.set(r.slot, r.nome);
      con.enviaCerto({ t: 'bemvindo', slot: r.slot });
      this.mandaJogadores();
      this.ev.aviso(`${r.nome} entrou na sala.`);
    };
    con.aoFechar = () => this.saiRemoto(r);
    con.aoRapido = (b) => this.rapidoAnfitriao(r, b);
    con.aoCerto = (msg) => this.certoAnfitriao(r, msg);
  }

  private criaEmpurrador(r: Remoto) {
    const j = this.d.jogador;
    const s = r.vis;
    r.corpo = this.mundo.w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(s[0], s[1], s[2]));
    this.mundo.w.createCollider(RAPIER.ColliderDesc.capsule(j.meia_altura, j.raio).setCollisionGroups(grupos(G_JOG, G_OBJ)), r.corpo);
  }

  private saiRemoto(r: Remoto) {
    if (!this.remotos.has(r.slot) || this.remotos.get(r.slot) !== r) return;
    this.remotos.delete(r.slot);
    this.nomes.delete(r.slot);
    if (r.corpo) this.mundo.w.removeRigidBody(r.corpo);
    for (const o of this.mundo.objs) if (o.dono === r.slot) this.devolveDono(o, r);
    this.mandaJogadores();
    if (r.con.pronta || r.entrada) this.ev.aviso(`${r.nome} saiu da sala.`);
  }

  private mandaJogadores() {
    const lista = [...this.nomes.entries()].map(([slot, nome]) => ({ slot, nome }));
    for (const r of this.remotos.values()) r.con.enviaCerto({ t: 'jogadores', lista });
  }

  private rapidoAnfitriao(r: Remoto, b: ArrayBuffer) {
    const tipo = new DataView(b).getUint8(0);
    if (tipo === T_PING) r.con.enviaRapido(codificaPing(T_PONG, lePing(b)));
    else if (tipo === T_PONG) r.con.rttMs = performance.now() - lePing(b);
    else if (tipo === T_ENTRADA) {
      const e = decodificaEntrada(b);
      // perda de pacotes pela sequência
      if (r.ultSeq >= 0) {
        const gap = (e.seq - r.ultSeq + 65536) % 65536;
        if (gap === 0 || gap > 30000) return; // repetido ou fora de ordem
        r.janela.p += gap - 1;
      }
      r.janela.r += 1;
      r.ultSeq = e.seq;
      r.entrada = e;
      if (e.dono) r.donoEstado = e.dono;
      if (r.ignorarObj !== NADA && e.pegandoObj !== r.ignorarObj) r.ignorarObj = NADA;
    }
  }

  private certoAnfitriao(r: Remoto, m: Record<string, unknown>) {
    if (m.t === 'quebrou') {
      const o = this.mundo.objs[m.obj as number];
      if (o && !o.quebrado) {
        o.quebrado = true;
        this.avisaTodos(`${o.def.nome} quebrou!`);
      }
    } else if (m.t === 'arremesso') {
      const o = this.mundo.objs[m.obj as number];
      if (o && o.dono === 0) {
        const pw = this.mundo.pontoMundo(o, m.ponto as V3);
        const imp = m.imp as V3;
        o.corpo.applyImpulseAtPoint({ x: imp[0], y: imp[1], z: imp[2] }, { x: pw[0], y: pw[1], z: pw[2] }, true);
      }
    } else if (m.t === 'reiniciar') this.reinicia();
  }

  avisaTodos(txt: string) {
    this.ev.aviso(txt);
    for (const r of this.remotos.values()) r.con.enviaCerto({ t: 'aviso', txt });
  }

  reinicia() {
    if (this.papel !== 'anfitriao') {
      this.conAnfitriao?.enviaCerto({ t: 'reiniciar' });
      return;
    }
    for (const o of this.mundo.objs) {
      if (o.dono !== 0) {
        const r = this.remotos.get(o.dono);
        r?.con.enviaCerto({ t: 'dono', obj: o.i, dono: 0 });
      }
    }
    this.mundo.reinicia();
    this.relogio = this.d.prova.relogio_s;
    this.palmas = 0;
    this.fase = 0;
    this.avisaTodos('Prova reiniciada.');
  }

  // ---------------- convidado ----------------

  private ligaConvidado(con: Transporte) {
    con.aoRapido = (b) => {
      const tipo = new DataView(b).getUint8(0);
      if (tipo === T_ESTADO) this.recebeEstado(decodificaEstado(b));
      else if (tipo === T_PONG) {
        this.rttMs = performance.now() - lePing(b);
        con.rttMs = this.rttMs;
      } else if (tipo === T_PING) con.enviaRapido(codificaPing(T_PONG, lePing(b)));
    };
    con.aoCerto = (m) => {
      if (m.t === 'jogadores') {
        this.nomes.clear();
        for (const j of m.lista as { slot: number; nome: string }[]) this.nomes.set(j.slot, j.nome);
      } else if (m.t === 'dono') this.mudaDono(m.obj as number, m.dono as number, m);
      else if (m.t === 'soltou') {
        if (this.pegando === m.obj) {
          this.solta();
          this.ev.aviso('Esticou demais: soltou!');
        }
      } else if (m.t === 'aviso') this.ev.aviso(m.txt as string);
    };
    // com conexão direta, a sinalização não é mais precisa; no relay, ela é o caminho
    if (!(con instanceof ConexaoRelay)) this.sinal.sair();
  }

  private recebeEstado(e: Estado) {
    if (this.ultSeqEstado >= 0) {
      const gap = (e.seq - this.ultSeqEstado + 65536) % 65536;
      if (gap === 0 || gap > 30000) return;
      this.perdaEstado.p += gap - 1;
    }
    this.perdaEstado.r += 1;
    this.ultSeqEstado = e.seq;
    const agora = performance.now();
    const delta = agora - e.tempoMs;
    this.deltas.push(delta);
    if (this.deltas.length > 60) this.deltas.shift();
    this.minDelta = Math.min(...this.deltas);
    this.buffer.push({ t: e.tempoMs, e });
    while (this.buffer.length > 2 && this.buffer[1].t < agora - this.minDelta - 1000) this.buffer.shift();
    this.relogio = e.relogio;
    this.palmas = e.palmas;
    this.fase = e.fase;
  }

  private mudaDono(obj: number, dono: number, m: Record<string, unknown>) {
    const o = this.mundo.objs[obj];
    if (!o) return;
    if (dono === this.meuSlot && this.pegando === obj) {
      const p = m.p as V3, q = m.q as number[], v = m.v as V3, w = m.w as V3;
      this.marcaErro(obj, p, q as [number, number, number, number]);
      o.corpo.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
      o.corpo.setTranslation({ x: p[0], y: p[1], z: p[2] }, true);
      o.corpo.setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] }, true);
      o.corpo.setLinvel({ x: v[0], y: v[1], z: v[2] }, true);
      o.corpo.setAngvel({ x: w[0], y: w[1], z: w[2] }, true);
      o.vAnterior = [v[0], v[1], v[2]];
      this.meuDono = obj;
    } else if (this.meuDono === obj && dono !== this.meuSlot) {
      this.largaDono();
    }
  }

  private largaDono() {
    if (this.meuDono < 0) return;
    const o = this.mundo.objs[this.meuDono];
    o.corpo.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    const pz = this.mundo.pose(o);
    this.vistos[o.i].p = pz.p;
    this.vistos[o.i].q = pz.q;
    this.erro[o.i].ativo = -1; // marca o erro na próxima pose interpolada
    this.meuDono = -1;
  }

  private marcaErro(i: number, novoP: V3, novoQ: [number, number, number, number]) {
    const v = this.vistos[i];
    this.erro[i].p.set(v.p[0] - novoP[0], v.p[1] - novoP[1], v.p[2] - novoP[2]);
    this.erro[i].q.set(...v.q);
    this.erro[i].ativo = 1;
    void novoQ;
  }

  // ---------------- pegar, soltar, arremessar ----------------

  maoAlvo(): V3 {
    const pg = this.d.pegar;
    const p = this.eu.pos;
    const y = this.camYaw;
    const alt = pg.mao_altura + Math.max(-0.7, Math.min(0.9, this.camPitch * 1.1 + 0.25));
    return [p[0] + Math.sin(y) * pg.mao_frente, p[1] - this.d.jogador.meia_altura - this.d.jogador.raio + alt, p[2] + Math.cos(y) * pg.mao_frente];
  }

  tentaPegar(): boolean {
    const cam = this.render.cam;
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    const ray = new RAPIER.Ray({ x: cam.position.x, y: cam.position.y, z: cam.position.z }, { x: dir.x, y: dir.y, z: dir.z });
    const hit = this.mundo.w.castRay(ray, 12, true, undefined, grupos(G_JOG, G_OBJ));
    if (!hit) return false;
    const pt = ray.pointAt(hit.timeOfImpact);
    const p = this.eu.pos;
    if (Math.hypot(pt.x - p[0], pt.y - p[1], pt.z - p[2]) > this.d.pegar.alcance) return false;
    const corpo = hit.collider.parent();
    const o = this.mundo.objs.find((x) => x.corpo.handle === corpo?.handle);
    if (!o) return false;
    this.pegaObj(o.i, inversoLocal(this.mundo.pose(o), [pt.x, pt.y, pt.z]));
    return true;
  }

  pegaObj(i: number, local: V3) {
    if (this.pegando !== NADA) this.solta();
    this.pegando = i;
    this.pontoLocal = local;
  }

  solta() {
    if (this.pegando === NADA) return;
    if (this.meuDono === this.pegando) {
      const o = this.mundo.objs[this.meuDono];
      this.soltarFinal = this.estadoDono(o);
      this.largaDono();
    }
    this.pegando = NADA;
  }

  arremessa(forca01: number) {
    if (this.pegando === NADA) return;
    const dir = new THREE.Vector3();
    this.render.cam.getWorldDirection(dir);
    dir.y += 0.35;
    dir.normalize();
    const o = this.mundo.objs[this.pegando];
    const k = this.d.arremesso.impulso_max * Math.max(0.15, Math.min(1, forca01)) * Math.min(1, o.corpo.mass() / 6 + 0.4);
    const imp: V3 = [dir.x * k, dir.y * k, dir.z * k];
    if (this.papel === 'anfitriao' || this.meuDono === o.i) {
      const pw = this.mundo.pontoMundo(o, this.pontoLocal);
      o.corpo.applyImpulseAtPoint({ x: imp[0], y: imp[1], z: imp[2] }, { x: pw[0], y: pw[1], z: pw[2] }, true);
    } else this.conAnfitriao?.enviaCerto({ t: 'arremesso', obj: o.i, imp, ponto: this.pontoLocal });
    this.solta();
  }

  private estadoDono(o: Obj): NonNullable<Entrada['dono']> {
    const pz = this.mundo.pose(o);
    const v = o.corpo.linvel();
    const w = o.corpo.angvel();
    return { id: o.i, p: pz.p, q: pz.q, v: [v.x, v.y, v.z], w: [w.x, w.y, w.z] };
  }

  // ---------------- simulação ----------------

  private aoTick() {
    const agora = performance.now();
    this.acum += Math.min(250, agora - this.ultTick) / 1000;
    this.ultTick = agora;
    let n = 0;
    while (this.acum >= 1 / 60 && n < 5) {
      const t0 = performance.now();
      this.passo(1 / 60);
      this.passoMs = this.passoMs * 0.9 + (performance.now() - t0) * 0.1;
      this.acum -= 1 / 60;
      n++;
    }
    if (n === 5) this.acum = 0;
  }

  private passo(dt: number) {
    this.tick++;
    this.eu.passo(this.cmd, this.camYaw, dt, this.pegando !== NADA);
    this.cmd.pular = false;
    if (this.papel === 'anfitriao') this.passoAnfitriao(dt);
    else this.passoConvidado(dt);
  }

  private passoAnfitriao(dt: number) {
    const m = this.mundo;
    // empurradores dos convidados na posição que eles informaram
    for (const r of this.remotos.values()) {
      if (r.corpo && r.entrada) {
        const p = r.entrada.p;
        r.corpo.setNextKinematicTranslation({ x: p[0], y: p[1], z: p[2] });
      }
    }
    // quem está segurando o quê
    const maos = new Map<number, { slot: number; local: V3; mao: V3 }[]>();
    const add = (obj: number, slot: number, local: V3, mao: V3) => {
      if (obj === NADA || !m.objs[obj]) return;
      if (!maos.has(obj)) maos.set(obj, []);
      maos.get(obj)!.push({ slot, local, mao });
    };
    add(this.pegando, 0, this.pontoLocal, this.maoAlvo());
    for (const r of this.remotos.values()) {
      if (r.entrada && r.entrada.pegandoObj !== r.ignorarObj) add(r.entrada.pegandoObj, r.slot, r.entrada.pontoLocal, r.entrada.mao);
    }
    // dono temporário: um convidado segurando sozinho simula o objeto no PC dele
    for (const o of m.objs) {
      const h = maos.get(o.i) ?? [];
      if (o.dono !== 0) {
        const r = this.remotos.get(o.dono);
        const aindaSo = h.length === 1 && h[0].slot === o.dono;
        if (!r || !aindaSo) this.devolveDono(o, r);
        else if (r.donoEstado && r.donoEstado.id === o.i) {
          const s = r.donoEstado;
          o.corpo.setNextKinematicTranslation({ x: s.p[0], y: s.p[1], z: s.p[2] });
          o.corpo.setNextKinematicRotation({ x: s.q[0], y: s.q[1], z: s.q[2], w: s.q[3] });
        }
      } else if (this.d.rede.segura_dono_sozinho && h.length === 1 && h[0].slot !== 0 && !o.quebrado) {
        const r = this.remotos.get(h[0].slot);
        if (r) this.daDono(o, r);
      }
    }
    // braços elásticos (objetos simulados aqui)
    for (const [obj, lista] of maos) {
      const o = m.objs[obj];
      if (o.dono !== 0) continue;
      for (const h of lista) {
        const dist = m.puxa(o, h.local, h.mao, dt);
        if (dist > this.d.pegar.estica_max) {
          if (h.slot === 0) {
            this.solta();
            this.ev.aviso('Esticou demais: soltou!');
          } else {
            const r = this.remotos.get(h.slot);
            if (r) {
              r.ignorarObj = obj;
              r.con.enviaCerto({ t: 'soltou', obj });
            }
          }
        }
      }
    }
    m.w.step(this.eq);
    this.eq.clear();
    for (const o of m.objs) {
      if (o.dono === 0 && m.checaQuebra(o)) this.avisaTodos(`${o.def.nome} quebrou!`);
    }
    this.contaPontos(dt);
    // estado para os convidados
    const cada = Math.max(1, Math.round(60 / this.d.rede.estado_hz));
    if (this.tick % cada === 0 && this.remotos.size > 0) {
      const b = codificaEstado(this.montaEstado());
      for (const r of this.remotos.values()) r.con.enviaRapido(b);
    }
    if (this.tick % 60 === 0) {
      for (const r of this.remotos.values()) {
        r.con.enviaRapido(codificaPing(T_PING, performance.now()));
        const tot = r.janela.r + r.janela.p;
        r.perdaPct = tot > 0 ? (100 * r.janela.p) / tot : 0;
        r.janela = { r: 0, p: 0 };
      }
    }
  }

  private daDono(o: Obj, r: Remoto) {
    const pz = this.mundo.pose(o);
    const v = o.corpo.linvel();
    const w = o.corpo.angvel();
    o.dono = r.slot;
    r.donoEstado = null;
    o.corpo.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    r.con.enviaCerto({ t: 'dono', obj: o.i, dono: r.slot, p: pz.p, q: pz.q, v: [v.x, v.y, v.z], w: [w.x, w.y, w.z] });
  }

  private devolveDono(o: Obj, r: Remoto | undefined) {
    const s = r?.donoEstado && r.donoEstado.id === o.i ? r.donoEstado : null;
    o.corpo.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    if (s) {
      o.corpo.setTranslation({ x: s.p[0], y: s.p[1], z: s.p[2] }, true);
      o.corpo.setRotation({ x: s.q[0], y: s.q[1], z: s.q[2], w: s.q[3] }, true);
      o.corpo.setLinvel({ x: s.v[0], y: s.v[1], z: s.v[2] }, true);
      o.corpo.setAngvel({ x: s.w[0], y: s.w[1], z: s.w[2] }, true);
      o.vAnterior = [...s.v];
    }
    o.dono = 0;
    if (r) {
      r.donoEstado = null;
      r.con.enviaCerto({ t: 'dono', obj: o.i, dono: 0 });
    }
  }

  private contaPontos(dt: number) {
    if (this.fase !== 0) return;
    this.relogio = Math.max(0, this.relogio - dt);
    let palmas = 0;
    const lista = this.d.prova.palmas;
    for (const id of lista) {
      const o = this.mundo.objs.find((x) => x.def.id === id);
      if (!o) continue;
      const v = o.corpo.linvel();
      if (this.mundo.naMarca(o) && !o.quebrado && Math.hypot(v.x, v.y, v.z) < 0.3) o.paradoNaMarca += dt;
      else o.paradoNaMarca = 0;
      if (o.paradoNaMarca >= this.d.prova.parado_para_contar_s) palmas++;
    }
    if (palmas !== this.palmas && palmas > this.palmas) this.avisaTodos(`${palmas} de ${lista.length} na marca!`);
    this.palmas = palmas;
    if (palmas === lista.length) {
      this.fase = 1;
      this.avisaTodos(`Entregue com ${Math.ceil(this.relogio)} s sobrando!`);
    } else if (this.relogio <= 0) {
      this.fase = 2;
      this.avisaTodos(`Tempo esgotado: ${palmas} de ${lista.length}.`);
    }
  }

  private montaEstado(): Estado {
    const jogadores: EstadoJogador[] = [];
    jogadores.push({ slot: 0, p: this.eu.pos, yaw: this.eu.yaw, pegandoObj: this.pegando, pontoLocal: this.pontoLocal, mao: this.maoAlvo() });
    for (const r of this.remotos.values()) {
      if (!r.entrada) continue;
      const e = r.entrada;
      const peg = e.pegandoObj === r.ignorarObj ? NADA : e.pegandoObj;
      jogadores.push({ slot: r.slot, p: e.p, yaw: e.yaw, pegandoObj: peg, pontoLocal: e.pontoLocal, mao: e.mao });
    }
    return {
      seq: this.seq++,
      tempoMs: Math.floor(performance.now()),
      relogio: this.relogio,
      palmas: this.palmas,
      fase: this.fase,
      jogadores,
      objetos: this.mundo.objs.map((o) => ({ id: o.i, ...this.mundo.pose(o), dono: o.dono, quebrado: o.quebrado })),
    };
  }

  private passoConvidado(dt: number) {
    const m = this.mundo;
    if (this.meuDono >= 0) {
      const o = m.objs[this.meuDono];
      m.puxa(o, this.pontoLocal, this.maoAlvo(), dt);
    }
    // objetos que não são meus seguem o estado interpolado
    const alvo = this.interpolado();
    if (alvo) {
      for (const ob of alvo.objetos) {
        const o = m.objs[ob.id];
        if (!o || ob.id === this.meuDono) continue;
        o.corpo.setNextKinematicTranslation({ x: ob.p[0], y: ob.p[1], z: ob.p[2] });
        o.corpo.setNextKinematicRotation({ x: ob.q[0], y: ob.q[1], z: ob.q[2], w: ob.q[3] });
        o.quebrado = ob.quebrado;
        o.dono = ob.dono;
      }
    }
    m.w.step();
    if (this.meuDono >= 0) {
      const o = m.objs[this.meuDono];
      if (m.checaQuebra(o)) this.conAnfitriao?.enviaCerto({ t: 'quebrou', obj: o.i });
    }
    const cada = Math.max(1, Math.round(60 / this.d.rede.entrada_hz));
    if (this.tick % cada === 0 && this.conAnfitriao) {
      const e: Entrada = {
        seq: this.seq++,
        tempoMs: Math.floor(performance.now()),
        p: this.eu.pos,
        yaw: this.eu.yaw,
        mao: this.maoAlvo(),
        pegandoObj: this.pegando,
        pontoLocal: this.pontoLocal,
      };
      if (this.meuDono >= 0) e.dono = this.estadoDono(m.objs[this.meuDono]);
      else if (this.soltarFinal) {
        e.dono = this.soltarFinal;
        this.soltarFinal = null;
      }
      this.conAnfitriao.enviaRapido(codificaEntrada(e));
    }
    if (this.tick % 60 === 0 && this.conAnfitriao) {
      this.conAnfitriao.enviaRapido(codificaPing(T_PING, performance.now()));
      const tot = this.perdaEstado.r + this.perdaEstado.p;
      this.perdaEstado.pct = tot > 0 ? (100 * this.perdaEstado.p) / tot : 0;
      this.perdaEstado.r = 0;
      this.perdaEstado.p = 0;
    }
  }

  // Estado do anfitrião "interpolacao_ms" atrás do tempo estimado dele: liso mesmo com pacote atrasado ou perdido.
  private interpolado(): Estado | null {
    const b = this.buffer;
    if (b.length === 0) return null;
    const t = performance.now() - this.minDelta - this.d.rede.interpolacao_ms;
    if (t <= b[0].t || b.length === 1) return b[0].e;
    let k = b.length - 1;
    for (let i = 0; i < b.length - 1; i++) {
      if (b[i].t <= t && t <= b[i + 1].t) { k = i; break; }
    }
    if (k === b.length - 1) return b[k].e; // sem pacote novo: segura o último (sem extrapolar)
    const A = b[k].e, B = b[k + 1].e;
    const a = (t - b[k].t) / Math.max(1, b[k + 1].t - b[k].t);
    const qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
    const objetos = A.objetos.map((oa) => {
      const ob = B.objetos.find((x) => x.id === oa.id) ?? oa;
      qa.set(...oa.q);
      qb.set(...ob.q);
      qa.slerp(qb, a);
      return { ...ob, p: lerp3(oa.p, ob.p, a), q: [qa.x, qa.y, qa.z, qa.w] as [number, number, number, number] };
    });
    const jogadores = A.jogadores.map((ja) => {
      const jb = B.jogadores.find((x) => x.slot === ja.slot) ?? ja;
      let dy = jb.yaw - ja.yaw;
      while (dy > Math.PI) dy -= 2 * Math.PI;
      while (dy < -Math.PI) dy += 2 * Math.PI;
      return { ...jb, p: lerp3(ja.p, jb.p, a), yaw: ja.yaw + dy * a, mao: lerp3(ja.mao, jb.mao, a) };
    });
    return { ...B, objetos, jogadores };
  }

  // ---------------- desenho ----------------

  private desenha() {
    const agora = performance.now();
    const dt = Math.min(0.1, (agora - this.ultQuadro) / 1000);
    this.ultQuadro = agora;
    this.fpsConta.n++;
    if (agora - this.fpsConta.t > 1000) {
      this.fpsConta.fps = (this.fpsConta.n * 1000) / (agora - this.fpsConta.t);
      this.fpsConta = { n: 0, t: agora, fps: this.fpsConta.fps };
    }
    const m = this.mundo;
    const alvo = this.papel === 'convidado' ? this.interpolado() : null;
    for (const o of m.objs) {
      let pz: Pose;
      let quebrado = o.quebrado;
      if (this.papel === 'anfitriao' || o.i === this.meuDono || !alvo) pz = m.pose(o);
      else {
        const ob = alvo.objetos.find((x) => x.id === o.i)!;
        pz = { p: ob.p, q: ob.q };
        quebrado = ob.quebrado;
      }
      const er = this.erro[o.i];
      if (er.ativo === -1) {
        // acabou de deixar de ser meu: a diferença entre onde estava e o estado recebido some aos poucos
        const v = this.vistos[o.i];
        er.p.set(v.p[0] - pz.p[0], v.p[1] - pz.p[1], v.p[2] - pz.p[2]);
        er.q.set(...v.q);
        er.ativo = 1;
      }
      let p = pz.p;
      let q = pz.q;
      if (er.ativo > 0) {
        const k = Math.exp(-dt * 8);
        er.p.multiplyScalar(k);
        const qa = er.q.clone().slerp(new THREE.Quaternion(...pz.q), 1 - k);
        er.q.copy(qa);
        p = [p[0] + er.p.x, p[1] + er.p.y, p[2] + er.p.z];
        q = [qa.x, qa.y, qa.z, qa.w];
        if (er.p.length() < 0.002 && qa.angleTo(new THREE.Quaternion(...pz.q)) < 0.002) er.ativo = 0;
      }
      this.vistos[o.i] = { p, q, quebrado, dono: o.dono };
      this.render.poseObjeto(o.i, p, q, quebrado);
    }
    // jogadores
    const lista: VistaJogador[] = [];
    const maoDe = (obj: number, local: V3): V3 | null => {
      if (obj === NADA || !this.vistos[obj]) return null;
      return m.pontoMundo(m.objs[obj], local, this.vistos[obj]);
    };
    lista.push({ p: this.eu.pos, yaw: this.eu.yaw, mao: maoDe(this.pegando, this.pontoLocal), slot: this.meuSlot, nome: this.meuNome, ehEu: true });
    if (this.papel === 'anfitriao') {
      for (const r of this.remotos.values()) {
        if (!r.entrada) continue;
        const k = 1 - Math.exp(-dt * 20);
        r.vis = lerp3(r.vis, r.entrada.p, k);
        let dy = r.entrada.yaw - r.yawVis;
        while (dy > Math.PI) dy -= 2 * Math.PI;
        while (dy < -Math.PI) dy += 2 * Math.PI;
        r.yawVis += dy * k;
        const peg = r.entrada.pegandoObj === r.ignorarObj ? NADA : r.entrada.pegandoObj;
        lista.push({ p: r.vis, yaw: r.yawVis, mao: maoDe(peg, r.entrada.pontoLocal), slot: r.slot, nome: r.nome, ehEu: false });
      }
    } else if (alvo) {
      for (const j of alvo.jogadores) {
        if (j.slot === this.meuSlot) continue;
        lista.push({ p: j.p, yaw: j.yaw, mao: maoDe(j.pegandoObj, j.pontoLocal), slot: j.slot, nome: this.nomes.get(j.slot) ?? '?', ehEu: false });
      }
    }
    this.remotosVistos = new Map(lista.map((v) => [v.slot, v]));
    this.render.jogadores(lista);
    // câmera não atravessa parede: encurta a distância se o cenário estiver no caminho
    const ep = this.eu.pos;
    const tr = Render.traseira(this.camYaw, this.camPitch);
    const n = Math.hypot(...tr);
    const raio = new RAPIER.Ray({ x: ep[0], y: ep[1] + 0.6, z: ep[2] }, { x: tr[0] / n, y: tr[1] / n, z: tr[2] / n });
    const bate = m.w.castRay(raio, 4.2 * n, true, undefined, grupos(G_JOG, G_CENARIO));
    const dist = bate ? Math.max(0.6, (bate.timeOfImpact - 0.25) / n) : 4.2;
    this.render.camera(ep, this.camYaw, this.camPitch, dist);
    this.render.desenha();
  }

  // ---------------- painel e ponte de teste ----------------

  painel(): Painel {
    const linhas: Painel['linhas'] = [];
    if (this.papel === 'anfitriao') {
      for (const r of this.remotos.values()) {
        linhas.push({ quem: r.nome, tipo: r.con.tipo, rtt: r.con.rttMs, envio: r.con.kbpsEnvio, recebe: r.con.kbpsRecebe, perda: r.perdaPct });
      }
    } else if (this.conAnfitriao) {
      const c = this.conAnfitriao;
      linhas.push({ quem: this.nomes.get(0) ?? 'anfitrião', tipo: c.tipo, rtt: c.rttMs, envio: c.kbpsEnvio, recebe: c.kbpsRecebe, perda: this.perdaEstado.pct });
    }
    return {
      papel: this.papel === 'anfitriao' ? 'anfitrião (física aqui)' : `convidado (jogador ${this.meuSlot + 1})`,
      sala: this.sala,
      sinal: this.sinal.nome,
      turn: this.ice.provedor + (this.ice.soTurn ? ' (forçado)' : ''),
      linhas,
      fps: this.fpsConta.fps,
      passoMs: this.passoMs,
      objetosAcordados: this.mundo.objs.filter((o) => !o.corpo.isSleeping()).length,
      interpMs: this.d.rede.interpolacao_ms,
      sim: this.sim,
      estadoHz: this.d.rede.estado_hz,
    };
  }

  estadoTeste() {
    return {
      papel: this.papel,
      conectado: this.papel === 'anfitriao' ? this.sinal.nome !== '' : !!this.conAnfitriao?.pronta,
      slot: this.meuSlot,
      eu: this.eu.pos,
      pegando: this.pegando === NADA ? null : this.pegando,
      meuDono: this.meuDono,
      relogio: this.relogio,
      palmas: this.palmas,
      fase: this.fase,
      objetos: this.vistos.map((v, i) => ({ id: this.d.objetos[i].id, p: v.p, q: v.q, quebrado: v.quebrado, dono: this.mundo.objs[i].dono })),
      jogadores: [...this.remotosVistos.values()].map((v) => ({ slot: v.slot, nome: v.nome, p: v.p, segurando: v.mao !== null })),
      painel: this.painel(),
    };
  }
}

function lerp3(a: V3, b: V3, t: number): V3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
