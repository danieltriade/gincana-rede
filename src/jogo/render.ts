// Desenho em "grey box": caixas cinza, cores só para separar objetos e jogadores.
import * as THREE from 'three';
import type { Dados, V3 } from './dados';
import type { Caixa } from './mundo';

export const CORES_JOGADOR = ['#e2574c', '#3d8fe0', '#4cb860', '#e0a13d'];

export type VistaJogador = { p: V3; yaw: number; mao: V3 | null; slot: number; nome: string; ehEu: boolean };

export class Render {
  r: THREE.WebGLRenderer;
  cena = new THREE.Scene();
  cam = new THREE.PerspectiveCamera(65, 1, 0.1, 100);
  private objs: THREE.Group[] = [];
  private jogs = new Map<number, { g: THREE.Group; braco: THREE.Mesh; nome: THREE.Sprite; nomeTxt: string }>();
  private matQuebrado = new THREE.MeshStandardMaterial({ color: '#555', roughness: 1 });
  private matsObj: THREE.MeshStandardMaterial[] = [];

  constructor(public canvas: HTMLCanvasElement, private d: Dados, caixas: Caixa[]) {
    this.r = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.r.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.r.shadowMap.enabled = true;
    this.cena.background = new THREE.Color('#20232a');
    this.cena.fog = new THREE.Fog('#20232a', 18, 40);
    this.cena.add(new THREE.HemisphereLight('#dfe6ff', '#3a3530', 1.1));
    const sol = new THREE.DirectionalLight('#ffffff', 1.6);
    sol.position.set(4, 10, 3);
    sol.castShadow = true;
    sol.shadow.mapSize.set(1024, 1024);
    const sc = sol.shadow.camera;
    sc.left = -11; sc.right = 11; sc.top = 9; sc.bottom = -9; sc.far = 30;
    this.cena.add(sol);

    const cores: Record<Caixa['tipo'], string> = { chao: '#5c6068', parede: '#8a8e96', palco: '#6e5a48', rampa: '#6e5a48' };
    for (const c of caixas) {
      const m = new THREE.Mesh(
        new THREE.BoxGeometry(c.meio[0] * 2, c.meio[1] * 2, c.meio[2] * 2),
        new THREE.MeshStandardMaterial({ color: cores[c.tipo], roughness: 0.95 }),
      );
      m.position.set(...c.centro);
      if (c.giroX) m.rotation.x = c.giroX;
      m.receiveShadow = true;
      m.castShadow = c.tipo !== 'chao';
      this.cena.add(m);
    }
    // marca no palco
    const mk = d.prova.marca;
    const marca = new THREE.Mesh(
      new THREE.PlaneGeometry(mk.meio[0] * 2, mk.meio[2] * 2),
      new THREE.MeshBasicMaterial({ color: '#f2c230', transparent: true, opacity: 0.35 }),
    );
    marca.rotation.x = -Math.PI / 2;
    marca.position.set(mk.centro[0], mk.centro[1] + 0.005, mk.centro[2]);
    this.cena.add(marca);
    const borda = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.PlaneGeometry(mk.meio[0] * 2, mk.meio[2] * 2)),
      new THREE.LineBasicMaterial({ color: '#f2c230' }),
    );
    borda.rotation.x = -Math.PI / 2;
    borda.position.copy(marca.position).setY(marca.position.y + 0.01);
    this.cena.add(borda);
    const rotulo = this.texto('MARCA', '#f2c230', 64);
    rotulo.position.set(mk.centro[0], mk.centro[1] + 2.2, mk.centro[2] + mk.meio[2]);
    rotulo.scale.set(2, 0.5, 1);
    this.cena.add(rotulo);
    const porta = this.texto('PORTA', '#cfd3da', 48);
    porta.position.set(0, d.cenario.porta_altura + 0.4, d.cenario.parede_meio_z - 0.2);
    porta.scale.set(1.4, 0.35, 1);
    this.cena.add(porta);

    for (const def of d.objetos) {
      const g = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({ color: def.cor, roughness: 0.8 });
      this.matsObj.push(mat);
      for (const p of def.partes) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(p.meio[0] * 2, p.meio[1] * 2, p.meio[2] * 2), mat);
        m.position.set(...p.pos);
        m.castShadow = true;
        m.receiveShadow = true;
        g.add(m);
      }
      this.cena.add(g);
      this.objs.push(g);
    }
    this.redimensiona();
    window.addEventListener('resize', () => this.redimensiona());
  }

  private texto(t: string, cor: string, px: number, sempreVisivel = false): THREE.Sprite {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 128;
    const x = c.getContext('2d')!;
    x.font = `bold ${px}px system-ui, sans-serif`;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.lineWidth = 8;
    x.strokeStyle = 'rgba(0,0,0,0.7)';
    x.strokeText(t, 256, 64);
    x.fillStyle = cor;
    x.fillText(t, 256, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: !sempreVisivel }));
  }

  redimensiona() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.r.setSize(w, h, false);
    this.cam.aspect = w / h;
    this.cam.updateProjectionMatrix();
  }

  poseObjeto(i: number, p: V3, q: [number, number, number, number], quebrado: boolean) {
    const g = this.objs[i];
    g.position.set(...p);
    g.quaternion.set(...q);
    for (const m of g.children as THREE.Mesh[]) m.material = quebrado ? this.matQuebrado : this.matsObj[i];
  }

  jogadores(lista: VistaJogador[]) {
    const vistos = new Set<number>();
    const j = this.d.jogador;
    for (const v of lista) {
      vistos.add(v.slot);
      let e = this.jogs.get(v.slot);
      if (!e || e.nomeTxt !== v.nome) {
        if (e) this.cena.remove(e.g, e.braco, e.nome);
        const g = new THREE.Group();
        const mat = new THREE.MeshStandardMaterial({ color: CORES_JOGADOR[v.slot % 4], roughness: 0.7 });
        const corpo = new THREE.Mesh(new THREE.CapsuleGeometry(j.raio, j.meia_altura * 2, 4, 12), mat);
        corpo.castShadow = true;
        g.add(corpo);
        const nariz = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.12, 0.25), new THREE.MeshStandardMaterial({ color: '#222' }));
        nariz.position.set(0, j.meia_altura * 0.8, j.raio);
        g.add(nariz);
        const braco = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1, 8), mat);
        braco.castShadow = true;
        const nome = this.texto(v.nome, CORES_JOGADOR[v.slot % 4], 56, true);
        nome.scale.set(1.6, 0.4, 1);
        this.cena.add(g, braco, nome);
        e = { g, braco, nome, nomeTxt: v.nome };
        this.jogs.set(v.slot, e);
      }
      e.g.position.set(...v.p);
      e.g.rotation.y = v.yaw;
      e.nome.visible = !v.ehEu;
      e.nome.position.set(v.p[0], v.p[1] + j.meia_altura + j.raio + 0.45, v.p[2]);
      // braço elástico: do ombro até o ponto de pega
      if (v.mao) {
        const ombro = new THREE.Vector3(v.p[0], v.p[1] + j.meia_altura * 0.6, v.p[2]);
        const mao = new THREE.Vector3(...v.mao);
        const dif = mao.clone().sub(ombro);
        const len = dif.length();
        e.braco.visible = len > 0.05;
        e.braco.scale.set(1, len, 1);
        e.braco.position.copy(ombro).addScaledVector(dif, 0.5);
        e.braco.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dif.normalize());
      } else e.braco.visible = false;
    }
    for (const [slot, e] of this.jogs) {
      if (!vistos.has(slot)) {
        this.cena.remove(e.g, e.braco, e.nome);
        this.jogs.delete(slot);
      }
    }
  }

  // Direção da câmera para trás (do foco até a câmera), para checar parede no caminho.
  static traseira(yaw: number, pitch: number): V3 {
    return [-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch) + 0.4 / 4.2, -Math.cos(yaw) * Math.cos(pitch)];
  }

  camera(alvo: V3, yaw: number, pitch: number, dist = 4.2) {
    const fx = Math.sin(yaw) * Math.cos(pitch);
    const fy = Math.sin(pitch);
    const fz = Math.cos(yaw) * Math.cos(pitch);
    const foco = new THREE.Vector3(alvo[0], alvo[1] + 0.6, alvo[2]);
    this.cam.position.set(foco.x - fx * dist, foco.y - fy * dist + 0.4 * (dist / 4.2), foco.z - fz * dist);
    this.cam.lookAt(foco);
  }

  desenha() {
    this.r.render(this.cena, this.cam);
  }
}
