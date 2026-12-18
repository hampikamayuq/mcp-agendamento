export type CodigoErro =
  | "HORARIO_OCUPADO"
  | "SESSAO_EXPIRADA"
  | "SEM_PERMISSAO"
  | "CODIGO_EXPIRADO"
  | "DOCTORALIA_FORA"
  | "ENTRADA_INVALIDA"
  | "NAO_ENCONTRADO";

export class ErroAgenda extends Error {
  constructor(
    public codigo: CodigoErro,
    mensagem: string,
  ) {
    super(mensagem);
    this.name = "ErroAgenda";
    Object.setPrototypeOf(this, ErroAgenda.prototype);
  }
}

/** Uma agenda do Doctoralia = profissional numa unidade. */
export interface Profissional {
  agendaId: number;
  nome: string;
  especialidade: string | null;
  unidade: string;
  unidadeId: number;
  teleconsulta: boolean;
}

export interface Servico {
  id: number;
  nome: string;
  duracaoMin: number;
  preco: number | null;
}

export interface HorarioLivre {
  agendaId: number;
  inicio: string;
  fim: string;
}

export interface Consulta {
  id: number;
  inicio: string;
  fim: string;
  agendaId: number;
  profissional: string;
  paciente: string;
  servico: string | null;
  convenio: string | null;
  status: number;
  primeiraVez: boolean;
  sala: string | null;
}

export interface Bloqueio {
  id: number;
  inicio: string;
  fim: string;
  diaInteiro: boolean;
  agendaIds: number[];
  motivo: string | null;
}

export interface Paciente {
  id: number;
  nome: string;
  telefone: string | null;
}

export interface EstadoAcesso {
  ok: boolean;
  adaptador: string;
  ultimaLeitura: string | null;
}

export interface Agenda {
  listarProfissionais(): Promise<Profissional[]>;
  listarServicos(agendaId: number): Promise<Servico[]>;
  /** de/ate: AAAA-MM-DD, inclusivos. */
  horariosLivres(p: { agendaId: number; servicoId: number; de: string; ate: string }): Promise<HorarioLivre[]>;
  /** nomesAgendas: id da agenda → nome de exibição, da mesma resposta dos eventos (displayName || name). */
  consultas(p: { de: string; ate: string; agendaId?: number }): Promise<{
    consultas: Consulta[];
    bloqueios: Bloqueio[];
    nomesAgendas: Record<number, string>;
  }>;
  buscarPaciente(termo: string): Promise<Paciente[]>;
  estado(): Promise<EstadoAcesso>;
}
