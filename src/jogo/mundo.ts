// Mundo físico (Rapier), montado a partir dos dados. O mesmo código roda no anfitrião
// (objetos dinâmicos de verdade) e nos convidados (objetos cinemáticos que seguem o estado recebido,
// exceto o que o convidado está segurando sozinho).
import RAPIER from '@dimforge/rapier3d-compat';
import type { Dados, DefObjeto, V3 } from './dados';

export const G_CENARIO = 1;
export const G_OBJ = 2;
export const G_JOG = 4;
export const grupos = (membro: number, filtro: number) => (membro << 16) | filtro;

export type Caixa = { centro: V3; meio: V3; giroX?: number; cor?: string; tipo: 'chao' | 'parede' | 'palco' | 'rampa' };

export type Obj = {
  i: number;
  def: DefObjeto;
  corpo: RAPIER.RigidBody;
  quebrado: boolean;
  dono: number; // 0 = anfitrião; senão, slot do convidado que segura sozinho
  vAnterior: V3;
  paradoNaMarca: number; // segundos parado dentro da marca
};

export type Pose = { p: V3; q: [number, number, number, number] };

export class Mundo {
  w: RAPIER.World;
  caixas: Caixa[] = [];
  objs: Obj[] = [];

  constructor(public d: Dados, public anfitriao: boolean) {
    this.w = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.w.timestep = 1 / 60;
    this.montaCenario();
    d.objetos.forEach((def, i) => this.criaObjeto(def, i));
  }

  private estatica(c: Caixa) {
    this.caixas.push(c);
    const corpo = this.w.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const desc = RAPIER.ColliderDesc.cuboid(c.meio[0], c.meio[1], c.meio[2])
      .setTranslation(c.centro[0], c.centro[1], c.centro[2])
      .setFriction(0.8)
      .setCollisionGroups(grupos(G_CENARIO, G_CENARIO | G_OBJ | G_JOG));
    if (c.giroX) {
      const s = Math.sin(c.giroX / 2);
      desc.setRotation({ x: s, y: 0, z: 0, w: Math.cos(c.giroX / 2) });
    }
    this.w.createCollider(desc, corpo);
  }

  private montaCenario() {
    const c = this.d.cenario;
    const [cx, cz] = [c.chao[0] / 2, c.chao[1] / 2];
    const h = c.parede_altura;
    const e = 0.15; // meia espessura das paredes
    this.estatica({ tipo: 'chao', centro: [0, -0.5, 0], meio: [cx, 0.5, cz] });
    this.estatica({ tipo: 'parede', centro: [0, h / 2, -cz - e], meio: [cx, h / 2, e] });
    this.estatica({ tipo: 'parede', centro: [0, h / 2, cz + e], meio: [cx, h / 2, e] });
    this.estatica({ tipo: 'parede', centro: [-cx - e, h / 2, 0], meio: [e, h / 2, cz] });
    this.estatica({ tipo: 'parede', centro: [cx + e, h / 2, 0], meio: [e, h / 2, cz] });
    // parede do meio com a porta estreita
    const pl = c.porta_largura / 2;
    const z = c.parede_meio_z;
    const lado = (cx - pl) / 2;
    this.estatica({ tipo: 'parede', centro: [-pl - lado, h / 2, z], meio: [lado, h / 2, e] });
    this.estatica({ tipo: 'parede', centro: [pl + lado, h / 2, z], meio: [lado, h / 2, e] });
    const vh = (h - c.porta_altura) / 2;
    this.estatica({ tipo: 'parede', centro: [0, c.porta_altura + vh, z], meio: [pl, vh, e] });
    // palco e rampa
    this.estatica({ tipo: 'palco', centro: c.palco.centro, meio: c.palco.meio });
    const r = c.rampa;
    const altura = c.palco.centro[1] + c.palco.meio[1];
    const ang = Math.atan2(altura, r.comprimento);
    const comp = Math.hypot(altura, r.comprimento) / 2;
    this.estatica({ tipo: 'rampa', centro: [r.centro[0], altura / 2 - 0.05, r.centro[2]], meio: [r.largura / 2, 0.05, comp], giroX: -ang });
  }

  private criaObjeto(def: DefObjeto, i: number) {
    const desc = (this.anfitriao ? RAPIER.RigidBodyDesc.dynamic() : RAPIER.RigidBodyDesc.kinematicPositionBased())
      .setTranslation(def.spawn[0], def.spawn[1], def.spawn[2])
      .setRotation(quatY(def.giro_y))
      .setLinearDamping(0.15)
      .setAngularDamping(0.6)
      .setCcdEnabled(true);
    const corpo = this.w.createRigidBody(desc);
    const vol = def.partes.reduce((a, p) => a + 8 * p.meio[0] * p.meio[1] * p.meio[2], 0);
    for (const p of def.partes) {
      const cd = RAPIER.ColliderDesc.cuboid(p.meio[0], p.meio[1], p.meio[2])
        .setTranslation(p.pos[0], p.pos[1], p.pos[2])
        .setDensity(def.massa / vol)
        .setFriction(def.atrito)
        .setRestitution(0.05)
        .setCollisionGroups(grupos(G_OBJ, G_CENARIO | G_OBJ | G_JOG));
      const col = this.w.createCollider(cd, corpo);
      col.setActiveCollisionTypes(RAPIER.ActiveCollisionTypes.DEFAULT | RAPIER.ActiveCollisionTypes.KINEMATIC_FIXED);
    }
    this.objs.push({ i, def, corpo, quebrado: false, dono: 0, vAnterior: [0, 0, 0], paradoNaMarca: 0 });
  }

  reinicia() {
    for (const o of this.objs) {
      const s = o.def.spawn;
      if (!this.anfitriao) continue;
      o.corpo.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
      o.corpo.setTranslation({ x: s[0], y: s[1], z: s[2] }, true);
      o.corpo.setRotation(quatY(o.def.giro_y), true);
      o.corpo.setLinvel({ x: 0, y: 0, z: 0 }, true);
      o.corpo.setAngvel({ x: 0, y: 0, z: 0 }, true);
      o.quebrado = false;
      o.dono = 0;
      o.vAnterior = [0, 0, 0];
      o.paradoNaMarca = 0;
    }
  }

  pose(o: Obj): Pose {
    const t = o.corpo.translation();
    const r = o.corpo.rotation();
    return { p: [t.x, t.y, t.z], q: [r.x, r.y, r.z, r.w] };
  }

  // Ponto local do objeto -> mundo
  pontoMundo(o: Obj, local: V3, pose = this.pose(o)): V3 {
    return somaV(pose.p, giraV(pose.q, local));
  }

  // Força de "braço elástico" de uma mão puxando o ponto de pega até a mão.
  puxa(o: Obj, local: V3, mao: V3, dt: number) {
    const pg = this.d.pegar;
    const pw = this.pontoMundo(o, local);
    const v = o.corpo.velocityAtPoint({ x: pw[0], y: pw[1], z: pw[2] });
    let f: V3 = [
      pg.mola * (mao[0] - pw[0]) - pg.amortecimento * v.x,
      pg.mola * (mao[1] - pw[1]) - pg.amortecimento * v.y,
      pg.mola * (mao[2] - pw[2]) - pg.amortecimento * v.z,
    ];
    const n = Math.hypot(...f);
    if (n > pg.forca_max) f = f.map((x) => (x * pg.forca_max) / n) as V3;
    o.corpo.applyImpulseAtPoint({ x: f[0] * dt, y: f[1] * dt, z: f[2] * dt }, { x: pw[0], y: pw[1], z: pw[2] }, true);
    return Math.hypot(mao[0] - pw[0], mao[1] - pw[1], mao[2] - pw[2]);
  }

  // Detecta quebra de objeto frágil por impacto (queda brusca de velocidade num passo).
  checaQuebra(o: Obj): boolean {
    if (!o.def.fragil || o.quebrado) return false;
    const v = o.corpo.linvel();
    const dv = Math.hypot(v.x - o.vAnterior[0], v.y - o.vAnterior[1], v.z - o.vAnterior[2]);
    o.vAnterior = [v.x, v.y, v.z];
    if (dv > o.def.fragil.impacto_ms) {
      o.quebrado = true;
      return true;
    }
    return false;
  }

  naMarca(o: Obj): boolean {
    const m = this.d.prova.marca;
    const t = o.corpo.translation();
    return Math.abs(t.x - m.centro[0]) <= m.meio[0] && Math.abs(t.z - m.centro[2]) <= m.meio[2] && t.y > m.centro[1] - 0.2 && t.y < m.centro[1] + 2;
  }
}

export function quatY(a: number) {
  return { x: 0, y: Math.sin(a / 2), z: 0, w: Math.cos(a / 2) };
}

export function somaV(a: V3, b: V3): V3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function giraV(q: [number, number, number, number], v: V3): V3 {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
}

export function inversoLocal(pose: Pose, pw: V3): V3 {
  const [x, y, z, w] = pose.q;
  const d: V3 = [pw[0] - pose.p[0], pw[1] - pose.p[1], pw[2] - pose.p[2]];
  return giraV([-x, -y, -z, w], d);
}
