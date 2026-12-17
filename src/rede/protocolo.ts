// Formato binário das mensagens rápidas (canal sem garantia de entrega).
// Estado do anfitrião (20 por segundo) e entrada de cada convidado (30 por segundo).

export const T_ESTADO = 1;
export const T_ENTRADA = 2;
export const T_PING = 3;
export const T_PONG = 4;

export const POS_ESCALA = 512; // 1/512 m (~2 mm); int16 cobre +-64 m

export type Pose = { p: [number, number, number]; q: [number, number, number, number] };

export type EstadoObjeto = Pose & { id: number; dono: number; quebrado: boolean };
export type EstadoJogador = {
  slot: number;
  p: [number, number, number];
  yaw: number;
  pegandoObj: number; // 255 = nada
  pontoLocal: [number, number, number];
  mao: [number, number, number];
};
export type Estado = {
  seq: number;
  tempoMs: number;
  relogio: number; // segundos restantes
  palmas: number;
  fase: number; // 0 jogando, 1 entregue, 2 tempo esgotado
  jogadores: EstadoJogador[];
  objetos: EstadoObjeto[];
};

export type Entrada = {
  seq: number;
  tempoMs: number;
  p: [number, number, number];
  yaw: number;
  mao: [number, number, number];
  pegandoObj: number; // 255 = nada
  pontoLocal: [number, number, number];
  // objeto do qual este convidado é dono temporário (segurando sozinho)
  dono?: { id: number; p: [number, number, number]; q: [number, number, number, number]; v: [number, number, number]; w: [number, number, number] };
};

const q16 = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v * POS_ESCALA)));

// Rotação "três menores": descarta o maior componente (2 bits) e guarda os outros 3 em 10 bits cada.
function packQuat(q: [number, number, number, number]): number {
  let maior = 0;
  for (let i = 1; i < 4; i++) if (Math.abs(q[i]) > Math.abs(q[maior])) maior = i;
  const s = q[maior] < 0 ? -1 : 1;
  let out = maior;
  const lim = Math.SQRT1_2;
  for (let i = 0; i < 4; i++) {
    if (i === maior) continue;
    const v = (q[i] * s + lim) / (2 * lim);
    const n = Math.max(0, Math.min(1023, Math.round(v * 1023)));
    out = (out << 10) | n;
  }
  return out >>> 0;
}

function unpackQuat(v: number): [number, number, number, number] {
  const maior = v >>> 30;
  const lim = Math.SQRT1_2;
  const vals: number[] = [];
  for (let k = 2; k >= 0; k--) vals.push((((v >>> (k * 10)) & 1023) / 1023) * 2 * lim - lim);
  const q: number[] = [0, 0, 0, 0];
  let j = 0;
  let soma = 0;
  for (let i = 0; i < 4; i++) {
    if (i === maior) continue;
    q[i] = vals[j++];
    soma += q[i] * q[i];
  }
  q[maior] = Math.sqrt(Math.max(0, 1 - soma));
  return q as [number, number, number, number];
}

class Escritor {
  dv: DataView;
  o = 0;
  constructor(tam: number) {
    this.dv = new DataView(new ArrayBuffer(tam));
  }
  u8(v: number) { this.dv.setUint8(this.o, v); this.o += 1; }
  u16(v: number) { this.dv.setUint16(this.o, v); this.o += 2; }
  u32(v: number) { this.dv.setUint32(this.o, v >>> 0); this.o += 4; }
  i16(v: number) { this.dv.setInt16(this.o, v); this.o += 2; }
  f32(v: number) { this.dv.setFloat32(this.o, v); this.o += 4; }
  pos(p: number[]) { this.i16(q16(p[0])); this.i16(q16(p[1])); this.i16(q16(p[2])); }
  fim(): ArrayBuffer { return (this.dv.buffer as ArrayBuffer).slice(0, this.o); }
}

class Leitor {
  dv: DataView;
  o = 0;
  constructor(b: ArrayBuffer) { this.dv = new DataView(b); }
  u8() { return this.dv.getUint8(this.o++); }
  u16() { const v = this.dv.getUint16(this.o); this.o += 2; return v; }
  u32() { const v = this.dv.getUint32(this.o); this.o += 4; return v; }
  i16() { const v = this.dv.getInt16(this.o); this.o += 2; return v; }
  f32() { const v = this.dv.getFloat32(this.o); this.o += 4; return v; }
  pos(): [number, number, number] { return [this.i16() / POS_ESCALA, this.i16() / POS_ESCALA, this.i16() / POS_ESCALA]; }
}

const yaw16 = (y: number) => Math.round((((y % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI) * 10000);

export function codificaEstado(e: Estado): ArrayBuffer {
  const w = new Escritor(16 + e.jogadores.length * 23 + e.objetos.length * 12);
  w.u8(T_ESTADO);
  w.u16(e.seq & 0xffff);
  w.u32(e.tempoMs);
  w.u16(Math.max(0, Math.round(e.relogio * 10)));
  w.u8(e.palmas);
  w.u8(e.fase);
  w.u8(e.jogadores.length);
  w.u8(e.objetos.length);
  for (const j of e.jogadores) {
    w.u8(j.slot);
    w.pos(j.p);
    w.i16(yaw16(j.yaw));
    w.u8(j.pegandoObj);
    w.pos(j.pontoLocal);
    w.pos(j.mao);
    w.u8(0);
  }
  for (const ob of e.objetos) {
    w.u8(ob.id);
    w.pos(ob.p);
    w.u32(packQuat(ob.q));
    w.u8((ob.dono & 7) | (ob.quebrado ? 8 : 0));
  }
  return w.fim();
}

export function decodificaEstado(b: ArrayBuffer): Estado {
  const r = new Leitor(b);
  r.u8();
  const seq = r.u16();
  const tempoMs = r.u32();
  const relogio = r.u16() / 10;
  const palmas = r.u8();
  const fase = r.u8();
  const nj = r.u8();
  const no = r.u8();
  const jogadores: EstadoJogador[] = [];
  for (let i = 0; i < nj; i++) {
    const slot = r.u8();
    const p = r.pos();
    const yaw = r.i16() / 10000;
    const pegandoObj = r.u8();
    const pontoLocal = r.pos();
    const mao = r.pos();
    r.u8();
    jogadores.push({ slot, p, yaw, pegandoObj, pontoLocal, mao });
  }
  const objetos: EstadoObjeto[] = [];
  for (let i = 0; i < no; i++) {
    const id = r.u8();
    const p = r.pos();
    const q = unpackQuat(r.u32());
    const f = r.u8();
    objetos.push({ id, p, q, dono: f & 7, quebrado: (f & 8) !== 0 });
  }
  return { seq, tempoMs, relogio, palmas, fase, jogadores, objetos };
}

export function codificaEntrada(e: Entrada): ArrayBuffer {
  const w = new Escritor(40 + (e.dono ? 53 : 0));
  w.u8(T_ENTRADA);
  w.u16(e.seq & 0xffff);
  w.u32(e.tempoMs);
  w.pos(e.p);
  w.i16(yaw16(e.yaw));
  w.pos(e.mao);
  w.u8(e.pegandoObj);
  w.pos(e.pontoLocal);
  if (e.dono) {
    w.u8(1);
    w.u8(e.dono.id);
    for (const v of [...e.dono.p, ...e.dono.q, ...e.dono.v, ...e.dono.w]) w.f32(v);
  } else w.u8(0);
  return w.fim();
}

export function decodificaEntrada(b: ArrayBuffer): Entrada {
  const r = new Leitor(b);
  r.u8();
  const seq = r.u16();
  const tempoMs = r.u32();
  const p = r.pos();
  const yaw = r.i16() / 10000;
  const mao = r.pos();
  const pegandoObj = r.u8();
  const pontoLocal = r.pos();
  const e: Entrada = { seq, tempoMs, p, yaw, mao, pegandoObj, pontoLocal };
  if (r.u8() === 1) {
    const id = r.u8();
    const f = Array.from({ length: 13 }, () => r.f32());
    e.dono = { id, p: [f[0], f[1], f[2]], q: [f[3], f[4], f[5], f[6]], v: [f[7], f[8], f[9]], w: [f[10], f[11], f[12]] };
  }
  return e;
}

export function codificaPing(tipo: number, t: number): ArrayBuffer {
  const w = new Escritor(9);
  w.u8(tipo);
  w.dv.setFloat64(1, t);
  w.o = 9;
  return w.fim();
}

export function lePing(b: ArrayBuffer): number {
  return new DataView(b).getFloat64(1);
}
