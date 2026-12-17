// Uma conexão WebRTC entre o anfitrião e um convidado, com dois canais:
// "rapido" (sem garantia, sem ordem: posições) e "certo" (confiável: eventos).
// Também mede banda, ping e se a conexão é direta ou retransmitida (TURN).

import type { SinalRelay } from './sinal';

export type TipoConexao =
  | 'procurando'
  | 'direta (mesma rede)'
  | 'direta (internet)'
  | 'retransmitida (TURN)'
  | 'retransmitida (servidor de salas)'
  | 'desconhecida';

// O que o jogo precisa de uma conexão. Duas implementações: WebRTC (direta ou por TURN)
// e o relay de reserva pelo servidor de salas.
export interface Transporte {
  readonly pronta: boolean;
  tipo: TipoConexao;
  rttMs: number;
  kbpsEnvio: number;
  kbpsRecebe: number;
  aoAbrir: () => void;
  aoFechar: () => void;
  aoRapido: (b: ArrayBuffer) => void;
  aoCerto: (m: Record<string, unknown>) => void;
  enviaRapido(b: ArrayBuffer): void;
  enviaCerto(m: Record<string, unknown>): void;
  fecha(): void;
}

export type RedeSimulada = { atrasoMs: number; variacaoMs: number; perda: number };

// STUN públicos e gratuitos. Com o servidor de salas, a lista vem de /ice, que pode
// incluir TURN com senha temporária (Cloudflare ou Metered, conforme a configuração do Worker).
export const STUN_PUBLICO: RTCIceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }];

export type ConfigIce = { servidores: RTCIceServer[]; provedor: string; soTurn: boolean };

export async function obtemIce(base: string, soTurn: boolean): Promise<ConfigIce> {
  if (base) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 4000);
      const r = await fetch(base.replace(/\/$/, '') + '/ice', { signal: ctl.signal, cache: 'no-store' });
      clearTimeout(t);
      if (r.ok) {
        const d = (await r.json()) as { provedor: string; iceServers: RTCIceServer[] };
        return { servidores: d.iceServers, provedor: d.provedor, soTurn };
      }
    } catch {
      /* segue com STUN */
    }
  }
  return { servidores: STUN_PUBLICO, provedor: 'nenhum', soTurn };
}

function esperaCandidatos(pc: RTCPeerConnection, maxMs: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((res) => {
    const t = setTimeout(res, maxMs);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(t);
        res();
      }
    });
  });
}

export class Conexao implements Transporte {
  pc: RTCPeerConnection;
  rapido: RTCDataChannel | null = null;
  certo: RTCDataChannel | null = null;
  tipo: TipoConexao = 'procurando';
  rttMs = 0;
  bytesEnviados = 0;
  bytesRecebidos = 0;
  kbpsEnvio = 0;
  kbpsRecebe = 0;
  private ultBytes = { e: 0, r: 0, t: performance.now() };
  aoAbrir: () => void = () => {};
  aoFechar: () => void = () => {};
  aoRapido: (b: ArrayBuffer) => void = () => {};
  aoCerto: (m: Record<string, unknown>) => void = () => {};
  private aberto = false;
  private fechado = false;
  private timerStats: number;

  constructor(public sim: RedeSimulada, iniciador: boolean, ice: ConfigIce) {
    // soTurn: teste que força a passagem pelo TURN (iceTransportPolicy 'relay')
    this.pc = new RTCPeerConnection({ iceServers: ice.servidores, iceTransportPolicy: ice.soTurn ? 'relay' : 'all' });
    if (iniciador) {
      this.liga(this.pc.createDataChannel('rapido', { ordered: false, maxRetransmits: 0 }));
      this.liga(this.pc.createDataChannel('certo', { ordered: true }));
    } else {
      this.pc.ondatachannel = (ev) => this.liga(ev.channel);
    }
    this.pc.onconnectionstatechange = () => {
      const s = this.pc.connectionState;
      if (s === 'failed' || s === 'closed' || s === 'disconnected') {
        // "disconnected" pode voltar sozinho; damos 4 s antes de desistir
        if (s === 'disconnected') {
          setTimeout(() => this.pc.connectionState === 'disconnected' && this.fecha(), 4000);
        } else this.fecha();
      }
    };
    this.timerStats = window.setInterval(() => this.atualizaStats(), 1000);
  }

  private liga(ch: RTCDataChannel) {
    ch.binaryType = 'arraybuffer';
    if (ch.label === 'rapido') this.rapido = ch;
    else this.certo = ch;
    ch.onopen = () => this.verificaAberto();
    ch.onclose = () => this.fecha();
    ch.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        this.bytesRecebidos += ev.data.length;
        try {
          this.aoCerto(JSON.parse(ev.data));
        } catch {
          /* ignora */
        }
      } else {
        this.bytesRecebidos += (ev.data as ArrayBuffer).byteLength;
        this.aoRapido(ev.data as ArrayBuffer);
      }
    };
  }

  private verificaAberto() {
    if (!this.aberto && this.rapido?.readyState === 'open' && this.certo?.readyState === 'open') {
      this.aberto = true;
      this.atualizaStats();
      this.aoAbrir();
    }
  }

  get pronta() {
    return this.aberto && !this.fechado;
  }

  async criaOferta(): Promise<RTCSessionDescriptionInit> {
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await esperaCandidatos(this.pc, 2500);
    return this.pc.localDescription!.toJSON();
  }

  async respondeOferta(oferta: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> {
    await this.pc.setRemoteDescription(oferta);
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await esperaCandidatos(this.pc, 2500);
    return this.pc.localDescription!.toJSON();
  }

  async recebeResposta(resp: RTCSessionDescriptionInit) {
    await this.pc.setRemoteDescription(resp);
  }

  // Envio rápido: a rede simulada pode atrasar e perder pacotes (só para teste).
  enviaRapido(b: ArrayBuffer) {
    if (!this.pronta || !this.rapido) return;
    if (this.sim.perda > 0 && Math.random() < this.sim.perda) return;
    this.bytesEnviados += b.byteLength;
    const ch = this.rapido;
    const atraso = this.sim.atrasoMs + Math.random() * this.sim.variacaoMs;
    if (atraso <= 0) {
      if (ch.readyState === 'open') ch.send(b);
    } else setTimeout(() => ch.readyState === 'open' && ch.send(b), atraso);
  }

  enviaCerto(m: Record<string, unknown>) {
    if (!this.pronta || !this.certo) return;
    const s = JSON.stringify(m);
    this.bytesEnviados += s.length;
    const ch = this.certo;
    const atraso = this.sim.atrasoMs;
    if (atraso <= 0) ch.send(s);
    else setTimeout(() => ch.readyState === 'open' && ch.send(s), atraso);
  }

  private async atualizaStats() {
    const agora = performance.now();
    const dt = (agora - this.ultBytes.t) / 1000;
    if (dt > 0.2) {
      this.kbpsEnvio = ((this.bytesEnviados - this.ultBytes.e) * 8) / 1000 / dt;
      this.kbpsRecebe = ((this.bytesRecebidos - this.ultBytes.r) * 8) / 1000 / dt;
      this.ultBytes = { e: this.bytesEnviados, r: this.bytesRecebidos, t: agora };
    }
    if (this.fechado) return;
    try {
      const st = await this.pc.getStats();
      let par: Record<string, unknown> | undefined;
      st.forEach((r) => {
        if (r.type === 'transport' && r.selectedCandidatePairId) par = st.get(r.selectedCandidatePairId);
      });
      if (!par) st.forEach((r) => {
        if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') par = r;
      });
      if (!par) return;
      const loc = st.get(par.localCandidateId as string);
      const rem = st.get(par.remoteCandidateId as string);
      const tipos = [loc?.candidateType, rem?.candidateType];
      if (tipos.includes('relay')) this.tipo = 'retransmitida (TURN)';
      else if (tipos.every((t) => t === 'host')) this.tipo = 'direta (mesma rede)';
      else if (tipos[0]) this.tipo = 'direta (internet)';
      else this.tipo = 'desconhecida';
    } catch {
      /* sem stats */
    }
  }

  fecha() {
    if (this.fechado) return;
    this.fechado = true;
    clearInterval(this.timerStats);
    try {
      this.pc.close();
    } catch {
      /* já */
    }
    this.aoFechar();
  }
}

// Relay de reserva: as mesmas mensagens, pelo WebSocket da sala no servidor de salas.
// É TCP (uma perda segura as seguintes), então tende a ter mais atraso que WebRTC/TURN.
export class ConexaoRelay implements Transporte {
  tipo: TipoConexao = 'retransmitida (servidor de salas)';
  rttMs = 0;
  kbpsEnvio = 0;
  kbpsRecebe = 0;
  bytesEnviados = 0;
  bytesRecebidos = 0;
  aoAbrir: () => void = () => {};
  aoFechar: () => void = () => {};
  aoRapido: (b: ArrayBuffer) => void = () => {};
  aoCerto: (m: Record<string, unknown>) => void = () => {};
  private aberto = false;
  private fechado = false;
  private ult = { e: 0, r: 0, t: performance.now() };
  private timer: number;

  // abreJa: o anfitrião já pode mandar; o convidado abre ao receber a primeira mensagem.
  constructor(public sim: RedeSimulada, private sinal: SinalRelay, private par: string, abreJa: boolean) {
    sinal.ouveRelay(par, {
      bin: (b) => {
        if (this.fechado) return;
        this.bytesRecebidos += b.byteLength;
        this.abre();
        this.aoRapido(b);
      },
      texto: (m) => {
        if (this.fechado) return;
        this.bytesRecebidos += JSON.stringify(m).length;
        this.abre();
        this.aoCerto(m);
      },
      saiu: () => this.fecha(),
    });
    this.timer = window.setInterval(() => this.mede(), 1000);
    if (abreJa) queueMicrotask(() => this.abre());
  }

  private abre() {
    if (this.aberto || this.fechado) return;
    this.aberto = true;
    this.aoAbrir();
  }

  get pronta() {
    return this.aberto && !this.fechado;
  }

  enviaRapido(b: ArrayBuffer) {
    if (!this.pronta) return;
    if (this.sim.perda > 0 && Math.random() < this.sim.perda) return;
    this.bytesEnviados += b.byteLength;
    const atraso = this.sim.atrasoMs + Math.random() * this.sim.variacaoMs;
    if (atraso <= 0) this.sinal.enviarBin(this.par, b);
    else setTimeout(() => !this.fechado && this.sinal.enviarBin(this.par, b), atraso);
  }

  enviaCerto(m: Record<string, unknown>) {
    if (this.fechado) return;
    const s = JSON.stringify(m);
    this.bytesEnviados += s.length;
    const atraso = this.sim.atrasoMs;
    if (atraso <= 0) this.sinal.enviar(this.par, { t: 'relay', m });
    else setTimeout(() => !this.fechado && this.sinal.enviar(this.par, { t: 'relay', m }), atraso);
  }

  private mede() {
    const agora = performance.now();
    const dt = (agora - this.ult.t) / 1000;
    this.kbpsEnvio = ((this.bytesEnviados - this.ult.e) * 8) / 1000 / dt;
    this.kbpsRecebe = ((this.bytesRecebidos - this.ult.r) * 8) / 1000 / dt;
    this.ult = { e: this.bytesEnviados, r: this.bytesRecebidos, t: agora };
  }

  fecha() {
    if (this.fechado) return;
    this.fechado = true;
    clearInterval(this.timer);
    this.sinal.ouveRelay(this.par, null);
    this.aoFechar();
  }
}
