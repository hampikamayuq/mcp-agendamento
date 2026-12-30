import {
  ErroAgenda,
  type Agenda,
  type Bloqueio,
  type Consulta,
  type ConsultaLida,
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
  /** O que chegou em cada criarPaciente, na ordem. */
  cadastros: unknown[];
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
  const cadastros: unknown[] = [];
  const cpfs = new Map<number, string>();
  const gravadas = new Map<number, ConsultaLida>();
  let proximoId = 9000;
  let erro: ErroAgenda | null = null;

  function entrar(metodo: string): void {
    chamadas.push(metodo);
    if (erro) throw erro;
  }

  return {
    chamadas,
    cadastros,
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
      return d.pacientes.filter(
        (p) => p.nome.toLowerCase().includes(t) || (p.telefone ?? "").toLowerCase().includes(t) || cpfs.get(p.id) === t,
      );
    },
    async estado() {
      entrar("estado");
      return { ok: true, adaptador: "falso", ultimaLeitura: null };
    },
    async horarioLivre({ agendaId, inicio }) {
      entrar("horarioLivre");
      return d.horarios.some((h) => h.agendaId === agendaId && h.inicio === inicio);
    },
    async lerConsulta(id) {
      entrar("lerConsulta");
      const g = gravadas.get(id);
      if (g) return { ...g };
      const c = d.consultas.find((x) => x.id === id);
      if (!c) throw new ErroAgenda("NAO_ENCONTRADO", "Consulta não encontrada.");
      return {
        id: c.id,
        agendaId: c.agendaId,
        inicio: c.inicio,
        duracaoMin: (Date.parse(`${c.fim}Z`) - Date.parse(`${c.inicio}Z`)) / 60000,
        pacienteId: null,
        pacienteNome: c.paciente,
        servicoId: null,
        servicoNome: c.servico,
        status: c.status,
        cancelada: false,
      };
    },
    async lerPaciente(id) {
      entrar("lerPaciente");
      const p = d.pacientes.find((x) => x.id === id);
      if (!p) throw new ErroAgenda("NAO_ENCONTRADO", "Paciente não encontrado.");
      return p;
    },
    async criarPaciente(p) {
      entrar("criarPaciente");
      const { nome, sobrenome, telefone } = p;
      cadastros.push(p);
      const id = proximoId++;
      if (p.cpf) cpfs.set(id, p.cpf);
      d.pacientes = [...d.pacientes, { id, nome: `${nome} ${sobrenome}`, telefone }];
      return { id };
    },
    async trocarTelefone({ id, telefone }) {
      entrar("trocarTelefone");
      if (!d.pacientes.some((x) => x.id === id)) throw new ErroAgenda("NAO_ENCONTRADO", "Paciente não encontrado.");
      d.pacientes = d.pacientes.map((x) => (x.id === id ? { ...x, telefone } : x));
    },
    async criarConsulta({ agendaId, servicoId, pacienteId, inicio }) {
      entrar("criarConsulta");
      const servico = (d.servicos[agendaId] ?? []).find((s) => s.id === servicoId);
      const paciente = d.pacientes.find((x) => x.id === pacienteId);
      const id = proximoId++;
      gravadas.set(id, {
        id,
        agendaId,
        inicio,
        duracaoMin: servico?.duracaoMin ?? 30,
        pacienteId,
        pacienteNome: paciente?.nome ?? "",
        servicoId,
        servicoNome: servico?.nome ?? null,
        status: 0,
        cancelada: false,
      });
      d.horarios = d.horarios.filter((h) => !(h.agendaId === agendaId && h.inicio === inicio));
      return { id };
    },
    async moverConsulta({ id, inicio }) {
      entrar("moverConsulta");
      const g = gravadas.get(id);
      if (!g) throw new ErroAgenda("NAO_ENCONTRADO", "Consulta não encontrada.");
      d.horarios = d.horarios.filter((h) => !(h.agendaId === g.agendaId && h.inicio === inicio));
      g.inicio = inicio;
    },
    async cancelarConsulta({ id }) {
      entrar("cancelarConsulta");
      const g = gravadas.get(id);
      if (!g) throw new ErroAgenda("NAO_ENCONTRADO", "Consulta não encontrada.");
      g.status = 1;
      g.cancelada = true;
    },
  };
}
