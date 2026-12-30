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

/** Dados opcionais do cadastro de um paciente novo, já validados e normalizados. */
export interface DadosExtrasPaciente {
  /** 11 dígitos, sem pontuação. Nunca junto com `passaporte`. */
  cpf?: string;
  passaporte?: string;
  /** AAAA-MM-DD */
  nascimento?: string;
  sexo?: "feminino" | "masculino" | "outro";
  email?: string;
  /** 8 dígitos, sem traço. */
  cep?: string;
  rua?: string;
  numero?: string;
  bairro?: string;
  cidade?: string;
  /** Sigla do estado, ex.: RJ. */
  estado?: string;
}

/** Uma consulta lida pelo id, para conferir antes e depois de gravar. */
export interface ConsultaLida {
  id: number;
  agendaId: number;
  inicio: string;
  duracaoMin: number;
  pacienteId: number | null;
  pacienteNome: string;
  servicoId: number | null;
  servicoNome: string | null;
  status: number;
  cancelada: boolean;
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

  // ----- escrita (usada só por src/escrita.ts, em duas etapas) -----
  /** O serviço cabe inteiro, livre, começando exatamente em `inicio` (AAAA-MM-DDTHH:MM:SS)? Sempre lido na hora. */
  horarioLivre(p: { agendaId: number; servicoId: number; inicio: string }): Promise<boolean>;
  lerConsulta(id: number): Promise<ConsultaLida>;
  lerPaciente(id: number): Promise<Paciente>;
  /**
   * Cadastra um paciente novo na unidade da agenda. `telefone` já formatado: (21) 99999-0000, +12025550123 ou "" (sem).
   * `enderecoPendente`: o cadastro foi criado, mas o endereço não pôde ser gravado.
   */
  criarPaciente(
    p: { agendaId: number; nome: string; sobrenome: string; telefone: string } & DadosExtrasPaciente,
  ): Promise<{ id: number; enderecoPendente?: boolean }>;
  /** Grava só o telefone na ficha. `telefone` já formatado. */
  trocarTelefone(p: { id: number; telefone: string }): Promise<void>;
  criarConsulta(p: { agendaId: number; servicoId: number; pacienteId: number; inicio: string }): Promise<{ id: number }>;
  moverConsulta(p: { id: number; agendaId: number; inicio: string }): Promise<void>;
  cancelarConsulta(p: { id: number }): Promise<void>;
}
