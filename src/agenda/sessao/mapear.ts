import { z } from "zod/v4";
import {
  ErroAgenda,
  type Bloqueio,
  type Consulta,
  type HorarioLivre,
  type Paciente,
  type Profissional,
  type Servico,
} from "../tipos.js";

type NomePedido = "agendas" | "servicos" | "horarios" | "eventos" | "pacientes";

function validar<T extends z.ZodType>(esquema: T, json: unknown, pedido: NomePedido): z.infer<T> {
  const r = esquema.safeParse(json);
  if (!r.success) {
    throw new ErroAgenda("DOCTORALIA_FORA", `o Doctoralia respondeu num formato inesperado (${pedido})`);
  }
  return r.data;
}

const texto = z.string().nullish();

// ---------- agendas ----------
const esquemaAgendas = z.array(
  z.object({
    id: z.number(),
    userFullName: z.string(),
    facilityId: z.number(),
    facilityName: z.string(),
    isVirtual: z.boolean().nullish(),
    active: z.boolean().nullish(),
  }),
);

export function mapearProfissionais(json: unknown): Profissional[] {
  return validar(esquemaAgendas, json, "agendas")
    .filter((a) => a.active !== false)
    .map((a) => ({
      agendaId: a.id,
      nome: a.userFullName,
      especialidade: null,
      unidade: a.facilityName,
      unidadeId: a.facilityId,
      teleconsulta: a.isVirtual === true,
    }));
}

// ---------- serviços ----------
const esquemaServicos = z.array(
  z.object({
    id: z.number(),
    name: z.string(),
    duration: z.number(),
    price: z.number().nullish(),
  }),
);

export function mapearServicos(json: unknown): Servico[] {
  return validar(esquemaServicos, json, "servicos").map((s) => ({
    id: s.id,
    nome: s.name,
    duracaoMin: s.duration,
    preco: s.price ? s.price : null,
  }));
}

// ---------- horários ----------
const esquemaHorarios = z.object({
  days: z.array(
    z.object({
      date: z.string(),
      freeSlots: z.array(
        z.object({
          scheduleId: z.number(),
          slots: z.array(
            z.object({
              start: z.string(),
              end: z.string(),
              isBusy: z.boolean().nullish(),
            }),
          ),
        }),
      ),
    }),
  ),
});

/** Hora local de São Paulo de `d`, como AAAA-MM-DDTHH:MM:SS (independe do TZ do processo). */
function relogioSaoPaulo(d: Date): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(d);
  const p = (t: string) => partes.find((x) => x.type === t)!.value;
  return `${p("year")}-${p("month")}-${p("day")}T${p("hour")}:${p("minute")}:${p("second")}`;
}

export function mapearHorarios(json: unknown, agora: Date): HorarioLivre[] {
  const dados = validar(esquemaHorarios, json, "horarios");
  const limite = relogioSaoPaulo(agora);
  const saida: HorarioLivre[] = [];
  for (const dia of dados.days) {
    for (const grupo of dia.freeSlots) {
      for (const s of grupo.slots) {
        if (s.isBusy) continue;
        if (s.start < limite) continue;
        saida.push({ agendaId: grupo.scheduleId, inicio: s.start, fim: s.end });
      }
    }
  }
  return saida;
}

/**
 * O Doctoralia devolve a grade crua da agenda (um horário por intervalo da grade), sem olhar a duração do
 * serviço. Aqui fica só o início em que o serviço cabe INTEIRO em horários livres seguidos, e o fim passa a
 * ser início + duração. Entrada e saída em hora local AAAA-MM-DDTHH:MM:SS.
 */
export function encaixarDuracao(horarios: HorarioLivre[], duracaoMin: number): HorarioLivre[] {
  if (!(duracaoMin > 0)) return horarios;
  const ms = (local: string) => Date.parse(`${local}Z`);
  const local = (t: number) => new Date(t).toISOString().slice(0, 19);
  const porAgenda = new Map<number, HorarioLivre[]>();
  for (const h of horarios) porAgenda.set(h.agendaId, [...(porAgenda.get(h.agendaId) ?? []), h]);
  const saida: HorarioLivre[] = [];
  for (const [agendaId, lista] of porAgenda) {
    const ordenada = [...lista].sort((a, b) => a.inicio.localeCompare(b.inicio));
    for (let i = 0; i < ordenada.length; i++) {
      const inicio = ms(ordenada[i]!.inicio);
      const preciso = inicio + duracaoMin * 60000;
      let coberto = ms(ordenada[i]!.fim);
      for (let j = i + 1; coberto < preciso && j < ordenada.length && ms(ordenada[j]!.inicio) <= coberto; j++) {
        coberto = Math.max(coberto, ms(ordenada[j]!.fim));
      }
      if (coberto >= preciso) saida.push({ agendaId, inicio: ordenada[i]!.inicio, fim: local(preciso) });
    }
  }
  return saida.sort((a, b) => a.inicio.localeCompare(b.inicio) || a.agendaId - b.agendaId);
}

// ---------- eventos ----------
const esquemaConsulta = z.object({
  id: z.number(),
  start: z.string(),
  end: z.string(),
  scheduleId: z.number(),
  title: texto,
  serviceName: texto,
  insuranceName: texto,
  status: z.number(),
  isPatientFirstTime: z.boolean().nullish(),
  roomName: texto,
  fake: z.boolean().nullish(),
});

const esquemaEventos = z.object({
  schedules: z
    .record(z.string(), z.object({ id: z.number(), displayName: texto, name: texto }))
    .nullish(),
  // Validadas depois de tirar as "fake": uma entrada fake incompleta não pode derrubar a resposta.
  appointments: z.array(z.unknown()),
  blocks: z
    .array(
      z.object({
        id: z.number(),
        start: z.string(),
        end: z.string(),
        allDay: z.boolean().nullish(),
        relatedSchedules: z.array(z.number()).nullish(),
        comments: texto,
      }),
    )
    .nullish(),
});

function ehFake(a: unknown): boolean {
  return typeof a === "object" && a !== null && (a as { fake?: unknown }).fake === true;
}

export function mapearEventos(json: unknown): {
  consultas: Consulta[];
  bloqueios: Bloqueio[];
  nomesAgendas: Record<number, string>;
} {
  const d = validar(esquemaEventos, json, "eventos");
  const profissionais = Object.fromEntries(
    Object.values(d.schedules ?? {}).map((s) => [s.id, s.displayName || s.name || String(s.id)]),
  );
  const reais = validar(z.array(esquemaConsulta), d.appointments.filter((a) => !ehFake(a)), "eventos");
  const consultas = reais.map((a) => ({
      id: a.id,
      inicio: a.start,
      fim: a.end,
      agendaId: a.scheduleId,
      profissional: profissionais[a.scheduleId] ?? String(a.scheduleId),
      paciente: a.title ?? "",
      servico: a.serviceName ?? null,
      convenio: a.insuranceName ?? null,
      status: a.status,
      primeiraVez: a.isPatientFirstTime ?? false,
      sala: a.roomName ?? null,
    }));
  const bloqueios = (d.blocks ?? []).map((b) => ({
    id: b.id,
    inicio: b.start,
    fim: b.end,
    diaInteiro: b.allDay ?? false,
    agendaIds: b.relatedSchedules ?? [],
    motivo: b.comments ?? null,
  }));
  return { consultas, bloqueios, nomesAgendas: profissionais };
}

// ---------- pacientes ----------
const esquemaPacientes = z.array(
  z.object({
    id: z.number(),
    firstName: texto,
    lastName: texto,
    phone: texto,
  }),
);

export function mapearPacientes(json: unknown): Paciente[] {
  return validar(esquemaPacientes, json, "pacientes").map((p) => ({
    id: p.id,
    nome: `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim(),
    telefone: p.phone ? p.phone : null,
  }));
}
