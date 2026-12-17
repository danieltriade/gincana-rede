// Tipos dos dados de design (public/dados/mudanca.json).
export type V3 = [number, number, number];

export type DefObjeto = {
  id: string;
  nome: string;
  massa: number;
  atrito: number;
  cor: string;
  spawn: V3;
  giro_y: number;
  fragil?: { impacto_ms: number };
  partes: { meio: V3; pos: V3 }[];
};

export type Dados = {
  versao: string;
  prova: { relogio_s: number; marca: { centro: V3; meio: V3 }; parado_para_contar_s: number; palmas: string[] };
  jogador: {
    raio: number;
    meia_altura: number;
    velocidade: number;
    velocidade_correndo: number;
    aceleracao: number;
    freio: number;
    pulo: number;
    gravidade: number;
    spawn: V3[];
  };
  pegar: { alcance: number; mao_frente: number; mao_altura: number; mola: number; amortecimento: number; forca_max: number; estica_max: number };
  arremesso: { impulso_max: number; carga_s: number };
  rede: { estado_hz: number; entrada_hz: number; interpolacao_ms: number; segura_dono_sozinho: boolean; reenvio_completo_s: number };
  cenario: {
    chao: [number, number];
    parede_altura: number;
    parede_meio_z: number;
    porta_largura: number;
    porta_altura: number;
    palco: { centro: V3; meio: V3 };
    rampa: { centro: V3; comprimento: number; largura: number };
  };
  objetos: DefObjeto[];
};

export async function carregaDados(): Promise<Dados> {
  const r = await fetch('./dados/mudanca.json', { cache: 'no-cache' });
  if (!r.ok) throw new Error('não consegui carregar os dados da prova');
  return (await r.json()) as Dados;
}
