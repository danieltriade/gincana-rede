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
