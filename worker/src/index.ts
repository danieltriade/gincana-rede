// Servidor de salas da Gincana (Cloudflare Worker + Durable Object).
// Faz três coisas, e nenhuma delas guarda segredo no código:
//  1. Sinalização: cada sala é um Durable Object; os navegadores se acham por WebSocket.
//  2. Relay de reserva: se a conexão direta (WebRTC) não abrir, as mensagens do jogo
//     passam pelo próprio WebSocket da sala. É mais lento que TURN (TCP), mas não exige conta nova.
//  3. /ice: devolve a lista de servidores STUN/TURN. O provedor de TURN é trocável por
//     configuração (TURN_PROVEDOR = nenhum | cloudflare | metered); as chaves ficam nos
//     segredos do Worker (wrangler secret), nunca no repositório.
import { DurableObject } from 'cloudflare:workers';

export interface Env {
  SALAS: DurableObjectNamespace<Sala>;
  ORIGENS: string; // origens permitidas, separadas por vírgula
  TURN_PROVEDOR?: string;
  TURN_TTL_S?: string;
  // segredos (só existem se configurados com "wrangler secret put")
  CF_TURN_KEY_ID?: string;
  CF_TURN_KEY_TOKEN?: string;
  METERED_APP?: string;
  METERED_API_KEY?: string;
}

const STUN: RTCIceServerLike[] = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
const MAX_POR_SALA = 8;
const MAX_TEXTO = 32 * 1024;
const MAX_BINARIO = 4 * 1024;

type RTCIceServerLike = { urls: string | string[]; username?: string; credential?: string };

function origemOk(req: Request, env: Env): string | null {
  const o = req.headers.get('Origin');
  if (!o) return null;
  const lista = env.ORIGENS.split(',').map((s) => s.trim());
  return lista.includes(o) ? o : null;
}

function cors(origem: string | null): Record<string, string> {
  return origem ? { 'Access-Control-Allow-Origin': origem, 'Access-Control-Allow-Methods': 'GET', Vary: 'Origin' } : {};
}

function json(dado: unknown, origem: string | null, status = 200) {
  return new Response(JSON.stringify(dado), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors(origem) },
  });
}

// Camada TURN trocável. Cada provedor devolve uma lista pronta para o RTCPeerConnection.
async function servidoresIce(env: Env): Promise<{ provedor: string; iceServers: RTCIceServerLike[] }> {
  const prov = (env.TURN_PROVEDOR || 'nenhum').toLowerCase();
  const ttl = Number(env.TURN_TTL_S || 3600);
  try {
    if (prov === 'cloudflare' && env.CF_TURN_KEY_ID && env.CF_TURN_KEY_TOKEN) {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.CF_TURN_KEY_ID}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.CF_TURN_KEY_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl }),
      });
      if (r.ok) {
        const d = (await r.json()) as { iceServers: RTCIceServerLike[] };
        return { provedor: 'cloudflare', iceServers: d.iceServers };
      }
    } else if (prov === 'metered' && env.METERED_APP && env.METERED_API_KEY) {
      const u = new URL(`https://${env.METERED_APP}.metered.live/api/v1/turn/credentials`);
      u.searchParams.set('apiKey', env.METERED_API_KEY);
      const r = await fetch(u);
      if (r.ok) {
        const d = (await r.json()) as RTCIceServerLike[];
        return { provedor: 'metered', iceServers: [...STUN, ...d.filter((s) => s.username)] };
      }
    }
  } catch {
    /* cai para só STUN */
  }
  return { provedor: 'nenhum', iceServers: STUN };
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const origem = origemOk(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origem) });
    if (url.pathname === '/') return new Response('gincana-salas ok\n', { headers: { 'Content-Type': 'text/plain' } });

    if (url.pathname === '/ice') {
      if (!origem) return json({ erro: 'origem não permitida' }, null, 403);
      return json(await servidoresIce(env), origem);
    }

    const m = url.pathname.match(/^\/sala\/([A-Z0-9]{4})$/);
    if (m) {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('esperava WebSocket', { status: 426 });
      if (!origem) return new Response('origem não permitida', { status: 403 });
      const id = url.searchParams.get('id') ?? '';
      if (!/^[a-z0-9]{1,24}$/.test(id)) return new Response('id inválido', { status: 400 });
      const stub = env.SALAS.get(env.SALAS.idFromName(m[1]));
      return stub.fetch(req);
    }
    return new Response('não encontrado', { status: 404 });
  },
} satisfies ExportedHandler<Env>;

const cod = new TextEncoder();
const dec = new TextDecoder();

// Uma sala. Usa WebSockets com hibernação: sala parada não consome nada.
export class Sala extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // o "ping" de manutenção é respondido sem acordar o objeto
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  async fetch(req: Request): Promise<Response> {
    const id = new URL(req.url).searchParams.get('id')!;
    for (const velho of this.ctx.getWebSockets(id)) {
      try {
        velho.close(4000, 'substituído');
      } catch {
        /* já */
      }
    }
    if (this.ctx.getWebSockets().length >= MAX_POR_SALA) return new Response('sala cheia', { status: 429 });
    const par = new WebSocketPair();
    this.ctx.acceptWebSocket(par[1], [id]);
    return new Response(null, { status: 101, webSocket: par[0] });
  }

  private quem(ws: WebSocket) {
    return this.ctx.getTags(ws)[0] ?? '';
  }

  webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer) {
    const de = this.quem(ws);
    if (typeof msg === 'string') {
      // texto: sinalização e mensagens confiáveis do relay. {para?, ...} -> {de, ...}
      if (msg.length > MAX_TEXTO) return;
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(msg);
      } catch {
        return;
      }
      if (!m || typeof m !== 'object' || Array.isArray(m)) return;
      m.de = de;
      const para = typeof m.para === 'string' ? m.para : null;
      const txt = JSON.stringify(m);
      for (const s of para ? this.ctx.getWebSockets(para) : this.ctx.getWebSockets()) {
        if (s !== ws) this.envia(s, txt);
      }
    } else {
      // binário: relay das mensagens rápidas. [n][id destino][corpo] -> [n][id origem][corpo]
      const b = new Uint8Array(msg);
      if (b.length < 2 || b.length > MAX_BINARIO) return;
      const n = b[0];
      if (1 + n > b.length) return;
      const para = dec.decode(b.subarray(1, 1 + n));
      const corpo = b.subarray(1 + n);
      const deB = cod.encode(de);
      const out = new Uint8Array(1 + deB.length + corpo.length);
      out[0] = deB.length;
      out.set(deB, 1);
      out.set(corpo, 1 + deB.length);
      for (const s of this.ctx.getWebSockets(para)) if (s !== ws) this.envia(s, out);
    }
  }

  private envia(s: WebSocket, dado: string | Uint8Array) {
    try {
      s.send(dado);
    } catch {
      /* socket fechando */
    }
  }

  private saiu(ws: WebSocket) {
    const de = this.quem(ws);
    const txt = JSON.stringify({ t: 'saiu', de });
    for (const s of this.ctx.getWebSockets()) if (s !== ws) this.envia(s, txt);
  }

  webSocketClose(ws: WebSocket, code: number) {
    this.saiu(ws);
    try {
      ws.close(code === 1005 ? 1000 : code, 'tchau');
    } catch {
      /* já */
    }
  }

  webSocketError(ws: WebSocket) {
    this.saiu(ws);
  }
}
