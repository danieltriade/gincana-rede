// Cliente MQTT 3.1.1 mínimo sobre WebSocket (QoS 0), só para a sinalização provisória.
// Usado até o servidor de salas próprio (Worker da Cloudflare) existir.
// Corredores públicos: não passa segredo nenhum por aqui; só ofertas WebRTC.

const enc = new TextEncoder();
const dec = new TextDecoder();

function strBytes(s: string): Uint8Array {
  const b = enc.encode(s);
  const out = new Uint8Array(b.length + 2);
  out[0] = b.length >> 8;
  out[1] = b.length & 255;
  out.set(b, 2);
  return out;
}

function remLen(n: number): number[] {
  const out: number[] = [];
  do {
    let d = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) d |= 128;
    out.push(d);
  } while (n > 0);
  return out;
}

function packet(header: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const len = parts.reduce((a, p) => a + p.length, 0);
  const rl = remLen(len);
  const out = new Uint8Array(new ArrayBuffer(1 + rl.length + len));
  out[0] = header;
  out.set(rl, 1);
  let o = 1 + rl.length;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export class Mqtt {
  private ws: WebSocket | null = null;
  private buf = new Uint8Array(0);
  private pid = 1;
  private ping: number | undefined;
  onMessage: (topic: string, payload: string) => void = () => {};
  onClose: () => void = () => {};

  connect(url: string, timeoutMs = 6000): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, ['mqtt']);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      const t = setTimeout(() => {
        ws.close();
        reject(new Error('timeout ' + url));
      }, timeoutMs);
      let ok = false;
      ws.onopen = () => {
        const id = 'g' + Math.random().toString(36).slice(2, 12);
        const vh = new Uint8Array([0, 4, 77, 81, 84, 84, 4, 2, 0, 60]); // MQTT, nível 4, clean session, keepalive 60 s
        ws.send(packet(0x10, vh, strBytes(id)));
      };
      ws.onmessage = (ev) => {
        const data = new Uint8Array(ev.data as ArrayBuffer);
        const nb = new Uint8Array(this.buf.length + data.length);
        nb.set(this.buf);
        nb.set(data, this.buf.length);
        this.buf = nb;
        this.parse((type, body) => {
          if (type === 2) {
            clearTimeout(t);
            if (body[1] !== 0) {
              reject(new Error('connack ' + body[1]));
              return;
            }
            ok = true;
            this.ping = window.setInterval(() => this.ws?.readyState === 1 && this.ws.send(new Uint8Array([0xc0, 0]).buffer), 30000);
            resolve();
          }
        });
      };
      ws.onerror = () => {
        if (!ok) {
          clearTimeout(t);
          reject(new Error('erro ' + url));
        }
      };
      ws.onclose = () => {
        clearInterval(this.ping);
        if (ok) this.onClose();
      };
    });
  }

  private parse(cb: (type: number, body: Uint8Array, flags: number) => void) {
    for (;;) {
      if (this.buf.length < 2) return;
      let mult = 1;
      let len = 0;
      let i = 1;
      let d: number;
      do {
        if (i >= this.buf.length) return;
        d = this.buf[i++];
        len += (d & 127) * mult;
        mult *= 128;
      } while (d & 128);
      if (this.buf.length < i + len) return;
      const type = this.buf[0] >> 4;
      const flags = this.buf[0] & 15;
      const body = this.buf.slice(i, i + len);
      this.buf = this.buf.slice(i + len);
      if (type === 3) {
        const tl = (body[0] << 8) | body[1];
        const topic = dec.decode(body.slice(2, 2 + tl));
        const qos = (flags >> 1) & 3;
        const off = 2 + tl + (qos > 0 ? 2 : 0);
        this.onMessage(topic, dec.decode(body.slice(off)));
      } else cb(type, body, flags);
    }
  }

  subscribe(topic: string) {
    const id = this.pid++ & 0xffff;
    this.ws?.send(packet(0x82, new Uint8Array([id >> 8, id & 255]), strBytes(topic), new Uint8Array([0])));
  }

  publish(topic: string, payload: string) {
    if (this.ws?.readyState !== 1) return;
    this.ws.send(packet(0x30, strBytes(topic), enc.encode(payload)));
  }

  close() {
    clearInterval(this.ping);
    try {
      this.ws?.send(new Uint8Array([0xe0, 0]).buffer);
      this.ws?.close();
    } catch {
      /* já fechado */
    }
    this.ws = null;
  }
}
