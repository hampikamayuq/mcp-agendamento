import {
  type Agenda,
  type EstadoAcesso,
  type HorarioLivre,
  ErroAgenda,
} from "../tipos.js";
import {
  conferirCancelamento,
  corpoCriarConsulta,
  corpoCriarPaciente,
  corpoEnderecoPaciente,
  corpoTelefonePaciente,
  temEndereco,
  encaixarDuracao,
  mapearAgendaCrua,
  mapearConsultaLida,
  mapearEventos,
  mapearIdCriado,
  mapearPacienteUm,
  mapearHorarios,
  mapearPacientes,
  mapearProfissionais,
  mapearServicos,
} from "./mapear.js";
import type { Navegador } from "./navegador.js";
import { parametrosBuscaPaciente, parametrosHorarios } from "./parametros.js";

const FORMATO_LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const MSG_FORA = "O Doctoralia não respondeu; tente de novo em alguns minutos.";

/** Confere o que o Doctoralia devolveu com o que foi pedido: a consulta de horários é um palpite não confirmado. */
function conferirHorarios(
  horarios: HorarioLivre[],
  p: { agendaId: number; de: string; ate: string },
): HorarioLivre[] {
  for (const h of horarios) {
    if (!FORMATO_LOCAL.test(h.inicio) || !FORMATO_LOCAL.test(h.fim)) throw new ErroAgenda("DOCTORALIA_FORA", MSG_FORA);
  }
  return horarios.filter((h) => h.agendaId === p.agendaId && h.inicio.slice(0, 10) >= p.de && h.inicio.slice(0, 10) <= p.ate);
}

export function criarAgendaSessao(nav: Navegador, relogio: () => Date = () => new Date()): Agenda {
  let ok = false;
  let ultimaLeitura: string | null = null;

  async function ler<T>(
    metodo: "GET" | "POST" | "PATCH",
    caminho: string,
    mapear: (json: unknown) => T,
    opcoes?: { consulta?: Record<string, string>; corpo?: unknown },
  ): Promise<T> {
    try {
      const resultado = mapear(await nav.pedir(metodo, caminho, opcoes));
      ok = true;
      ultimaLeitura = relogio().toISOString();
      return resultado;
    } catch (e) {
      ok = false;
      throw e;
    }
  }

  const agenda: Agenda = {
    listarProfissionais: () => ler("GET", "/api/schedules/for-booking", mapearProfissionais),

    listarServicos: (agendaId) => ler("GET", `/api/v3/schedules/${agendaId}/services`, mapearServicos),

    // O Doctoralia não filtra por serviço: busca a duração do serviço e encaixa na grade livre.
    async horariosLivres(p) {
      const servicos = await ler("GET", `/api/v3/schedules/${p.agendaId}/services`, mapearServicos);
      const servico = servicos.find((s) => s.id === p.servicoId);
      if (!servico) throw new ErroAgenda("NAO_ENCONTRADO", "Serviço não encontrado para este profissional.");
      return ler(
        "GET",
        `/api/schedules/${p.agendaId}/slots`,
        (j) => encaixarDuracao(conferirHorarios(mapearHorarios(j, relogio()), p), servico.duracaoMin),
        { consulta: parametrosHorarios(p) },
      );
    },

    consultas: (p) =>
      ler("POST", "/api/calendarevents", mapearEventos, {
        corpo: {
          from: p.de,
          to: `${p.ate}T23:59:59`,
          schedules: p.agendaId === undefined ? [] : [p.agendaId],
        },
      }),

    buscarPaciente: (termo) =>
      ler("GET", "/api/patients/search", mapearPacientes, { consulta: parametrosBuscaPaciente(termo) }),

    async estado(): Promise<EstadoAcesso> {
      return { ok, adaptador: "sessao", ultimaLeitura };
    },

    // ----- escrita: pedidos conferidos em 2026-12-19 numa agenda de teste (criar, mover e cancelar) -----
    async horarioLivre(p) {
      const dia = p.inicio.slice(0, 10);
      const livres = await agenda.horariosLivres({ agendaId: p.agendaId, servicoId: p.servicoId, de: dia, ate: dia });
      return livres.some((h) => h.inicio === p.inicio);
    },

    lerConsulta: (id) => ler("GET", `/api/appointments/${id}/for-edition`, mapearConsultaLida),

    lerPaciente: (id) => ler("GET", `/api/patients/${id}/for-booking`, mapearPacienteUm),

    async criarPaciente(p) {
      const crua = await ler("GET", "/api/schedules/for-booking", (j) => mapearAgendaCrua(j, p.agendaId));
      const criado = await ler("POST", "/api/patients", mapearIdCriado, { corpo: corpoCriarPaciente(crua, p) });
      if (!temEndereco(p)) return criado;
      // O endereço só entra pela ficha completa. Se falhar, o cadastro já existe: segue e avisa, em vez de perder a marcação.
      try {
        const corpo = await ler("GET", `/api/patients/${criado.id}`, (j) => corpoEnderecoPaciente(j, p));
        await ler("PATCH", `/api/patients/${criado.id}`, () => undefined, { corpo });
        return criado;
      } catch {
        return { ...criado, enderecoPendente: true };
      }
    },

    async trocarTelefone(p) {
      const corpo = await ler("GET", `/api/patients/${p.id}`, (j) => corpoTelefonePaciente(j, p.telefone));
      await ler("PATCH", `/api/patients/${p.id}`, () => undefined, { corpo });
    },

    async criarConsulta(p) {
      const crua = await ler("GET", "/api/schedules/for-booking", (j) => mapearAgendaCrua(j, p.agendaId));
      if (crua.somenteLeitura) throw new ErroAgenda("SEM_PERMISSAO", "Esta agenda é somente leitura no Doctoralia.");
      const corpo = await ler("GET", `/api/v3/schedules/${p.agendaId}/services`, (j) => corpoCriarConsulta(j, crua, p));
      return ler("POST", "/api/v3/appointments", mapearIdCriado, { corpo });
    },

    async moverConsulta(p) {
      const crua = await ler("GET", "/api/schedules/for-booking", (j) => mapearAgendaCrua(j, p.agendaId));
      await ler("PATCH", `/api/v1/appointments/${p.id}/move`, () => undefined, {
        corpo: {},
        consulta: {
          scheduleId: String(p.agendaId),
          startDateTime: p.inicio,
          notifyPatient: String(crua.avisarPaciente),
          sendAdvanceAppointment: "false",
        },
      });
    },

    async cancelarConsulta(p) {
      // reason 0: a tela oferece quatro motivos; 0 foi o aceito no teste (suposto "não especificar").
      await ler("PATCH", `/api/appointments/${p.id}/cancel`, conferirCancelamento, {
        corpo: { comments: "", reason: 0, sendAdvanceAppointment: false },
        consulta: { notifyPatient: "true" },
      });
    },
  };
  return agenda;
}
