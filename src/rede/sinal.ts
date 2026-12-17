// Sinalização: como os navegadores se acham para abrir a conexão WebRTC.
// Interface única; hoje a implementação usa corretores MQTT públicos (grátis, sem conta).
// Quando o Worker da Cloudflare existir, entra outra implementação com a mesma interface.
import { Mqtt } from './mqtt';

export type MsgSinal = { t: string; de: string; para?: string; [k: string]: unknown };

export interface Sinal {
  readonly meuId: string;
  entrar(sala: string): Promise<void>;
  enviar(para: string, msg: Omit<MsgSinal, 'de' | 'para'>): void;
  aoReceber: (msg: MsgSinal) => void;
  sair(): void;
  readonly nome: string;
}

const CORRETORES = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt'];
const PREFIXO = 'gincana-rede-v01';

export class SinalMqtt implements Sinal {
  readonly meuId: string;
  nome = '';
  aoReceber: (msg: MsgSinal) => void = () => {};
  private m: Mqtt | null = null;
  private sala = '';

  constructor(meuId: string, private corretores = CORRETORES) {
    this.meuId = meuId;
  }

  async entrar(sala: string) {
    this.sala = sala;
    let ultimoErro: unknown;
    for (const url of this.corretores) {
      const m = new Mqtt();
      try {
        await m.connect(url);
        this.m = m;
        this.nome = new URL(url).hostname;
        m.onMessage = (_t, p) => {
          try {
            const msg = JSON.parse(p) as MsgSinal;
            if (msg.de !== this.meuId) this.aoReceber(msg);
          } catch {
            /* mensagem estranha: ignora */
          }
        };
        m.subscribe(`${PREFIXO}/${sala}/${this.meuId}`);
        return;
      } catch (e) {
        ultimoErro = e;
      }
    }
    throw ultimoErro ?? new Error('sem corretor');
  }

  enviar(para: string, msg: Omit<MsgSinal, 'de' | 'para'>) {
    this.m?.publish(`${PREFIXO}/${this.sala}/${para}`, JSON.stringify({ ...msg, de: this.meuId, para }));
  }

  sair() {
    this.m?.close();
    this.m = null;
  }
}

// ---------------- servidor de salas próprio (Cloudflare Worker + Durable Object) ----------------
// Além da sinalização, serve de relay de reserva: se a conexão direta não abrir,
// as mensagens do jogo passam pelo WebSocket da sala.

export type OuvinteRelay = { bin(b: ArrayBuffer): void; texto(m: Record<string, unknown>): void; saiu(): void };

export interface SinalRelay extends Sinal {
  readonly relay: true;
  enviarBin(para: string, corpo: ArrayBuffer): void;
  ouveRelay(de: string, o: OuvinteRelay | null): void;
}

export function temRelay(s: Sinal): s is SinalRelay {
  return (s as Partial<SinalRelay>).relay === true;
}

const cod = new TextEncoder();
const dec = new TextDecoder();

export class SinalWorker implements SinalRelay {
  readonly relay = true as const;
  readonly meuId: string;
  nome = '';
  aoReceber: (msg: MsgSinal) => void = () => {};
  private ws: WebSocket | null = null;
  private ouvintes = new Map<string, OuvinteRelay>();
  private ping = 0;
  private saindo = false;
  bytesEnviados = 0;

  constructor(meuId: string, private base: string) {
    this.meuId = meuId;
  }

  entrar(sala: string): Promise<void> {
    const url = this.base.replace(/^http/, 'ws').replace(/\/$/, '') + `/sala/${sala}?id=${encodeURIComponent(this.meuId)}`;
    return new Promise((res, rej) => {
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      const t = setTimeout(() => {
        ws.close();
        rej(new Error('timeout no servidor de salas'));
      }, 8000);
      ws.onopen = () => {
        clearTimeout(t);
        this.ws = ws;
        this.nome = new URL(this.base).hostname;
        this.ping = window.setInterval(() => ws.readyState === 1 && ws.send('{"t":"ping"}'), 20000);
        res();
      };
      ws.onerror = () => {
        clearTimeout(t);
        rej(new Error('erro no servidor de salas'));
      };
      ws.onclose = () => {
        clearInterval(this.ping);
        if (this.saindo) return;
        for (const o of this.ouvintes.values()) o.saiu();
        this.aoReceber({ t: 'sinal-caiu', de: 'servidor' });
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          let m: MsgSinal;
          try {
            m = JSON.parse(ev.data);
          } catch {
            return;
          }
          if (m.t === 'pong') return;
          const o = this.ouvintes.get(m.de);
          if (m.t === 'relay') {
            o?.texto(m.m as Record<string, unknown>);
            return;
          }
          if (m.t === 'saiu') o?.saiu();
          this.aoReceber(m);
        } else {
          const b = new Uint8Array(ev.data as ArrayBuffer);
          const n = b[0];
          const de = dec.decode(b.subarray(1, 1 + n));
          this.ouvintes.get(de)?.bin(b.slice(1 + n).buffer);
        }
      };
    });
  }

  enviar(para: string, msg: Omit<MsgSinal, 'de' | 'para'>) {
    if (this.ws?.readyState !== 1) return;
    const s = JSON.stringify({ ...msg, para });
    this.bytesEnviados += s.length;
    this.ws.send(s);
  }

  enviarBin(para: string, corpo: ArrayBuffer) {
    if (this.ws?.readyState !== 1) return;
    const id = cod.encode(para);
    const out = new Uint8Array(1 + id.length + corpo.byteLength);
    out[0] = id.length;
    out.set(id, 1);
    out.set(new Uint8Array(corpo), 1 + id.length);
    this.ws.send(out);
  }

  ouveRelay(de: string, o: OuvinteRelay | null) {
    if (o) this.ouvintes.set(de, o);
    else this.ouvintes.delete(de);
  }

  sair() {
    this.saindo = true;
    clearInterval(this.ping);
    this.ws?.close();
    this.ws = null;
  }
}
