import {
  ErroAgenda,
  type Agenda,
  type Bloqueio,
  type Consulta,
  type HorarioLivre,
  type Paciente,
  type Profissional,
  type Servico,
} from "./tipos.js";

export interface DadosFalsos {
  profissionais: Profissional[];
  servicos: Record<number, Servico[]>;
  horarios: HorarioLivre[];
  consultas: Consulta[];
  bloqueios: Bloqueio[];
  pacientes: Paciente[];
  /** Sobrescreve/complementa o id → nome de exibição devolvido em consultas(). */
  nomesAgendas: Record<number, string>;
}

export type AgendaFalsa = Agenda & {
  chamadas: string[];
  falharCom(e: ErroAgenda | null): void;
};

const dia = (iso: string) => iso.slice(0, 10);
const noPeriodo = (iso: string, de: string, ate: string) => dia(iso) >= de && dia(iso) <= ate;

export function criarAgendaFalsa(dados: Partial<DadosFalsos> = {}): AgendaFalsa {
  const d: DadosFalsos = {
    profissionais: [],
    servicos: {},
    horarios: [],
    consultas: [],
    bloqueios: [],
    pacientes: [],
    nomesAgendas: {},
    ...dados,
  };
  const chamadas: string[] = [];
  let erro: ErroAgenda | null = null;

  function entrar(metodo: string): void {
    chamadas.push(metodo);
    if (erro) throw erro;
  }

  return {
    chamadas,
    falharCom(e) {
      erro = e;
    },
    async listarProfissionais() {
      entrar("listarProfissionais");
      return d.profissionais;
    },
    async listarServicos(agendaId) {
      entrar("listarServicos");
      const lista = d.servicos[agendaId];
      if (!lista) throw new ErroAgenda("NAO_ENCONTRADO", "Agenda não encontrada.");
      return lista;
    },
    async horariosLivres({ agendaId, de, ate }) {
      entrar("horariosLivres");
      return d.horarios.filter((h) => h.agendaId === agendaId && noPeriodo(h.inicio, de, ate));
    },
    async consultas({ de, ate, agendaId }) {
      entrar("consultas");
      const nomesAgendas: Record<number, string> = {};
      for (const c of d.consultas) nomesAgendas[c.agendaId] = c.profissional;
      Object.assign(nomesAgendas, d.nomesAgendas);
      return {
        nomesAgendas,
        consultas: d.consultas.filter(
          (c) => noPeriodo(c.inicio, de, ate) && (agendaId === undefined || c.agendaId === agendaId),
        ),
        bloqueios: d.bloqueios.filter(
          (b) => noPeriodo(b.inicio, de, ate) && (agendaId === undefined || b.agendaIds.includes(agendaId)),
        ),
      };
    },
    async buscarPaciente(termo) {
      entrar("buscarPaciente");
      const t = termo.toLowerCase();
      return d.pacientes.filter((p) => p.nome.toLowerCase().includes(t) || (p.telefone ?? "").toLowerCase().includes(t));
    },
    async estado() {
      entrar("estado");
      return { ok: true, adaptador: "falso", ultimaLeitura: null };
    },
  };
}
