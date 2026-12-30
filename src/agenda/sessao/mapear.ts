import { z } from "zod/v4";
import { type DadosExtrasPaciente,
  ErroAgenda,
  type Bloqueio,
  type Consulta,
  type ConsultaLida,
  type HorarioLivre,
  type Paciente,
  type Profissional,
  type Servico,
} from "../tipos.js";

type NomePedido = "agendas" | "servicos" | "horarios" | "eventos" | "pacientes" | "consulta" | "paciente" | "gravacao";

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

// ---------- escrita ----------
/** Status do Doctoralia que significam cancelada: pela clínica (1), pelo paciente (2), por falha técnica (7). */
const STATUS_CANCELADA = new Set([1, 2, 7]);
const HORA_LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

const esquemaConsultaLida = z.object({
  id: z.number(),
  startDateTime: z.string().regex(HORA_LOCAL),
  status: z.number(),
  schedule: z.object({ id: z.number() }),
  patient: z.object({ id: z.number(), firstName: texto, lastName: texto }).nullish(),
  services: z.array(z.object({ id: z.number(), name: texto, duration: z.number() })),
});

/** GET /api/appointments/{id}/for-edition */
export function mapearConsultaLida(json: unknown): ConsultaLida {
  const c = validar(esquemaConsultaLida, json, "consulta");
  const s = c.services[0];
  return {
    id: c.id,
    agendaId: c.schedule.id,
    inicio: c.startDateTime,
    duracaoMin: c.services.reduce((t, x) => t + x.duration, 0),
    pacienteId: c.patient?.id ?? null,
    pacienteNome: `${c.patient?.firstName ?? ""} ${c.patient?.lastName ?? ""}`.trim(),
    servicoId: s?.id ?? null,
    servicoNome: s?.name ?? null,
    status: c.status,
    cancelada: STATUS_CANCELADA.has(c.status),
  };
}

const esquemaPacienteUm = z.object({ id: z.number(), firstName: texto, lastName: texto, phone: texto });

/** GET /api/patients/{id}/for-booking */
export function mapearPacienteUm(json: unknown): Paciente {
  const p = validar(esquemaPacienteUm, json, "paciente");
  return { id: p.id, nome: `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim(), telefone: p.phone ? p.phone : null };
}

const sim = z.boolean().nullish();
const esquemaAgendaCrua = z.array(
  z.looseObject({
    id: z.number(),
    facilityId: z.number(),
    patientOwnerId: z.number().nullish(),
    readOnly: sim,
    notifyPatients: sim,
    notifyPatientsAdminBookings: sim,
    notifyPatientsReview: sim,
    suggestNextBookingOnline: sim,
  }),
);
const esquemaServicoCru = z.array(z.looseObject({ id: z.number(), name: z.string(), duration: z.number() }));

export interface AgendaCrua {
  id: number;
  unidadeId: number;
  donoDosPacientesId: number | null;
  somenteLeitura: boolean;
  avisarPaciente: boolean;
  avisarMarcacao: boolean;
  avisarAvaliacao: boolean;
  sugerirProxima: boolean;
}

export function mapearAgendaCrua(json: unknown, agendaId: number): AgendaCrua {
  const a = validar(esquemaAgendaCrua, json, "agendas").find((x) => x.id === agendaId);
  if (!a) throw new ErroAgenda("NAO_ENCONTRADO", "Profissional (agenda_id) não encontrado.");
  return {
    id: a.id,
    unidadeId: a.facilityId,
    donoDosPacientesId: a.patientOwnerId ?? null,
    somenteLeitura: a.readOnly === true,
    avisarPaciente: a.notifyPatients === true,
    avisarMarcacao: a.notifyPatientsAdminBookings === true,
    avisarAvaliacao: a.notifyPatientsReview === true,
    sugerirProxima: a.suggestNextBookingOnline === true,
  };
}

/**
 * Corpo de POST /api/v3/appointments, como a tela do Doctoralia monta (conferido em 2026-12-19 numa agenda de teste).
 * Os avisos ao paciente seguem a configuração da agenda. Sempre particular, sem sala, sem recorrência.
 */
export function corpoCriarConsulta(
  servicosCrus: unknown,
  agenda: AgendaCrua,
  p: { servicoId: number; pacienteId: number; inicio: string },
): unknown {
  const sv = validar(esquemaServicoCru, servicosCrus, "servicos").find((s) => s.id === p.servicoId) as
    | Record<string, unknown>
    | undefined;
  if (!sv) throw new ErroAgenda("NAO_ENCONTRADO", "Serviço não encontrado para este profissional.");
  const ou = (v: unknown, padrao: unknown) => (v === undefined ? padrao : v);
  return {
    comments: "",
    patientId: p.pacienteId,
    scheduleId: agenda.id,
    services: [
      {
        duration: sv.duration,
        id: sv.id,
        price: ou(sv.price, null),
        hasVoucher: false,
        name: sv.name,
        isDefault: ou(sv.isDefault, false),
        isFeatured: ou(sv.isFeatured, false),
        insuranceId: ou(sv.insuranceId, null),
        insuranceName: ou(sv.insuranceName, null),
        selfPayer: ou(sv.selfPayer, null),
        priceFrom: ou(sv.priceFrom, false),
        globalId: ou(sv.globalId, null),
      },
    ],
    startDateTime: p.inicio,
    roomId: null,
    notifications: {
      notifyAdminBooking: agenda.avisarMarcacao,
      notifyPatient: agenda.avisarPaciente,
      notifyPatientReview: agenda.avisarAvaliacao,
      notifyAdvanceAppointment: false,
      notifyCheckIn: false,
      suggestNextBookingOnline: agenda.sugerirProxima,
      onlinePaymentType: null,
    },
    communicationChannelId: null,
    paymentMethodId: null,
    noShowProtection: false,
    voucherId: null,
    voucherTypeId: null,
    recurrentSettings: null,
    waitingList: { enabled: false, settings: null },
    insuranceId: null,
    insuranceCardNumber: "",
    insurancePlanId: null,
  };
}

/** Resposta de POST /api/v3/appointments: o id da consulta, como número. */
export function mapearIdCriado(json: unknown): { id: number } {
  const id = validar(z.number().int().positive(), json, "gravacao");
  return { id };
}

/** Resposta de PATCH .../cancel: { succeed: true }. */
export function conferirCancelamento(json: unknown): void {
  const r = validar(z.looseObject({ succeed: z.boolean() }), json, "gravacao");
  if (!r.succeed) throw new ErroAgenda("DOCTORALIA_FORA", "o Doctoralia recusou o cancelamento");
}

/**
 * Corpo de POST /api/patients, como a tela do Doctoralia monta (conferido em 2026-12-19 com um paciente de teste).
 * O paciente fica com SMS e e-mail ligados, como na tela. CPF vai em `document` sem tipo; passaporte, com
 * documentType 0 (catálogo GET /api/patients/document-types). Sexo: 0 feminino, 1 masculino, 2 outro.
 * O endereço não entra aqui: vai depois, em corpoEnderecoPaciente.
 */
const SEXO = { feminino: 0, masculino: 1, outro: 2 } as const;
const TIPO_PASSAPORTE = 0;

export function corpoCriarPaciente(
  agenda: AgendaCrua,
  p: { nome: string; sobrenome: string; telefone: string } & DadosExtrasPaciente,
): unknown {
  if (agenda.donoDosPacientesId === null) {
    throw new ErroAgenda("DOCTORALIA_FORA", "o Doctoralia respondeu num formato inesperado (agendas)");
  }
  return {
    firstName: p.nome,
    lastName: p.sobrenome,
    phone: p.telefone,
    email: p.email ?? "",
    gender: p.sexo ? SEXO[p.sexo] : null,
    dateOfBirth: p.nascimento ? `${p.nascimento}T00:00:00` : null,
    documentType: p.passaporte ? TIPO_PASSAPORTE : null,
    document: p.cpf ?? p.passaporte ?? null,
    fiscalData: { fiscalCode: "", vatNumber: "" },
    insurance: null,
    insuranceId: null,
    insurancePlan: null,
    insurancePlanId: null,
    insuranceCardNumber: "",
    referenceId: null,
    isPublic: false,
    facilityId: agenda.unidadeId,
    scheduleId: agenda.id,
    createdFrom: null,
    subscribedCampaigns: false,
    numberOfNoShows: 0,
    sendEmail: true,
    sendSms: p.telefone !== "",
    ownerId: agenda.donoDosPacientesId,
    ownerName: "",
    userId: agenda.donoDosPacientesId,
  };
}

/** Corpo de PATCH /api/patients/{id} para trocar o telefone: a ficha inteira, como veio, só com o número novo. */
export function corpoTelefonePaciente(ficha: unknown, telefone: string): unknown {
  return { ...validar(z.looseObject({ id: z.number() }), ficha, "paciente"), phone: telefone };
}

export function temEndereco(p: DadosExtrasPaciente): boolean {
  return [p.cep, p.rua, p.numero, p.bairro, p.cidade, p.estado].some((x) => x !== undefined);
}

/**
 * Corpo de PATCH /api/patients/{id}: a ficha inteira, como veio de GET /api/patients/{id}, com o endereço por cima
 * (é assim que a tela grava; conferido em 2026-12-19). Só os campos informados mudam.
 */
export function corpoEnderecoPaciente(ficha: unknown, p: DadosExtrasPaciente): unknown {
  const f = validar(z.looseObject({ id: z.number() }), ficha, "paciente");
  return {
    ...f,
    ...(p.rua !== undefined ? { street: p.rua } : {}),
    ...(p.numero !== undefined ? { streetNumber: p.numero } : {}),
    ...(p.cep !== undefined ? { postalCode: p.cep } : {}),
    ...(p.bairro !== undefined ? { neighborhood: p.bairro } : {}),
    ...(p.cidade !== undefined ? { city: p.cidade } : {}),
    ...(p.estado !== undefined ? { state: p.estado } : {}),
    country: "BR",
  };
}
