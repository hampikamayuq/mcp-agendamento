import {
  type Agenda,
  type EstadoAcesso,
  ErroAgenda,
} from "../tipos.js";
import {
  mapearEventos,
  mapearHorarios,
  mapearPacientes,
  mapearProfissionais,
  mapearServicos,
} from "./mapear.js";
import type { Navegador } from "./navegador.js";
import { parametrosBuscaPaciente, parametrosHorarios } from "./parametros.js";

export function criarAgendaSessao(nav: Navegador, relogio: () => Date = () => new Date()): Agenda {
  let ok = false;
  let ultimaLeitura: string | null = null;

  async function ler<T>(
    metodo: "GET" | "POST",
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
      if (e instanceof ErroAgenda && e.codigo === "SESSAO_EXPIRADA") ok = false;
      throw e;
    }
  }

  return {
    listarProfissionais: () => ler("GET", "/api/schedules/for-booking", mapearProfissionais),

    listarServicos: (agendaId) => ler("GET", `/api/v3/schedules/${agendaId}/services`, mapearServicos),

    horariosLivres: (p) =>
      ler("GET", `/api/schedules/${p.agendaId}/slots`, (j) => mapearHorarios(j, relogio()), {
        consulta: parametrosHorarios(p),
      }),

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
  };
}
