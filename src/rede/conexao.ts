// Uma conexão WebRTC entre o anfitrião e um convidado, com dois canais:
// "rapido" (sem garantia, sem ordem: posições) e "certo" (confiável: eventos).
// Também mede banda, ping e se a conexão é direta ou retransmitida (TURN).

export type TipoConexao = 'procurando' | 'direta (mesma rede)' | 'direta (internet)' | 'retransmitida (TURN)' | 'desconhecida';

export type RedeSimulada = { atrasoMs: number; variacaoMs: number; perda: number };

export function servidoresIce(): RTCIceServer[] {
  // STUN públicos e gratuitos. O TURN (com senha temporária) entra quando o servidor de salas existir.
  return [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }];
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

export class Conexao {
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

  constructor(public sim: RedeSimulada, iniciador: boolean) {
    this.pc = new RTCPeerConnection({ iceServers: servidoresIce() });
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
