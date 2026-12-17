// Personagem do próprio jogador: anda no PC de quem joga, sem esperar a rede.
// Colide só com o cenário; empurra os objetos pelo corpo cinemático no mundo do anfitrião.
import RAPIER from '@dimforge/rapier3d-compat';
import type { Dados, V3 } from './dados';
import { G_CENARIO, G_JOG, G_OBJ, grupos, type Mundo } from './mundo';

export type Comandos = { frente: number; lado: number; correr: boolean; pular: boolean };

export class Personagem {
  corpo: RAPIER.RigidBody;
  col: RAPIER.Collider;
  kcc: RAPIER.KinematicCharacterController;
  vel: V3 = [0, 0, 0];
  noChao = false;
  yaw = 0; // para onde o corpo olha

  constructor(private m: Mundo, private d: Dados, spawn: V3) {
    const j = d.jogador;
    this.corpo = m.w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(spawn[0], spawn[1], spawn[2]));
    this.col = m.w.createCollider(
      RAPIER.ColliderDesc.capsule(j.meia_altura, j.raio).setCollisionGroups(grupos(G_JOG, G_CENARIO | G_OBJ)),
      this.corpo,
    );
    this.kcc = m.w.createCharacterController(0.02);
    this.kcc.enableAutostep(0.32, 0.25, false);
    this.kcc.enableSnapToGround(0.3);
    this.kcc.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    this.kcc.setApplyImpulsesToDynamicBodies(false);
  }

  get pos(): V3 {
    const t = this.corpo.translation();
    return [t.x, t.y, t.z];
  }

  teleporta(p: V3) {
    this.corpo.setTranslation({ x: p[0], y: p[1], z: p[2] }, true);
    this.vel = [0, 0, 0];
  }

  passo(c: Comandos, camYaw: number, dt: number, carregando: boolean) {
    const j = this.d.jogador;
    // direção pedida, relativa à câmera: frente = (sen, 0, cos), direita = (-cos, 0, sen)
    const fx = Math.sin(camYaw);
    const fz = Math.cos(camYaw);
    const dx = fx * c.frente - fz * c.lado;
    const dz = fz * c.frente + fx * c.lado;
    const n = Math.hypot(dx, dz);
    const vmax = (c.correr ? j.velocidade_correndo : j.velocidade) * (carregando ? 0.75 : 1);
    const alvo: V3 = n > 0 ? [(dx / n) * vmax, 0, (dz / n) * vmax] : [0, 0, 0];
    const taxa = n > 0 ? j.aceleracao : j.freio;
    for (const k of [0, 2]) {
      const dif = alvo[k] - this.vel[k];
      const maxd = taxa * dt;
      this.vel[k] += Math.abs(dif) < maxd ? dif : Math.sign(dif) * maxd;
    }
    if (n > 0.01) {
      const alvoYaw = Math.atan2(dx, dz);
      let dy = alvoYaw - this.yaw;
      while (dy > Math.PI) dy -= 2 * Math.PI;
      while (dy < -Math.PI) dy += 2 * Math.PI;
      this.yaw += dy * Math.min(1, dt * 12);
    }
    if (this.noChao) {
      this.vel[1] = -1;
      if (c.pular) this.vel[1] = j.pulo * (carregando ? 0.45 : 1);
    } else this.vel[1] -= j.gravidade * dt;
    const desejo = { x: this.vel[0] * dt, y: this.vel[1] * dt, z: this.vel[2] * dt };
    this.kcc.computeColliderMovement(this.col, desejo, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, grupos(G_JOG, G_CENARIO));
    const mv = this.kcc.computedMovement();
    this.noChao = this.kcc.computedGrounded();
    if (this.noChao && this.vel[1] < 0) this.vel[1] = 0;
    const t = this.corpo.translation();
    const novo = { x: t.x + mv.x, y: t.y + mv.y, z: t.z + mv.z };
    if (novo.y < -5) {
      const s = this.d.jogador.spawn[0];
      this.teleporta(s);
      return;
    }
    this.corpo.setNextKinematicTranslation(novo);
  }
}
