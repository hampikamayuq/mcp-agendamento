import fs from "node:fs";
import path from "node:path";
import { google } from "googleapis";
import type { Agenda, Bloqueio, Consulta } from "../agenda/tipos.js";
import { CORES_PADRAO } from "../config.js";

const TZ = "America/Sao_Paulo";
/** Acima disso, e de mais da metade dos eventos copiados, apagar vira erro (leitura vazia não zera o calendário). */
const LIMITE_APAGAR = 20;

interface DataHora {
  dateTime?: string;
  date?: string;
  timeZone?: string;
}

/** Subconjunto do evento do Google Calendar que o espelho usa. */
export interface EventoGoogle {
  id?: string;
  summary: string;
  description?: string;
  colorId?: string;
  start: DataHora;
  end: DataHora;
  transparency?: string;
  extendedProperties?: { private?: { doctoraliaId?: string } };
}

export interface ClienteCalendario {
  /** Todos os eventos da janela (percorre as páginas). timeMin/timeMax em ISO com fuso. */
  listar(calendarioId: string, timeMin: string, timeMax: string): Promise<EventoGoogle[]>;
  criar(calendarioId: string, evento: EventoGoogle): Promise<void>;
  atualizar(calendarioId: string, eventoId: string, evento: EventoGoogle): Promise<void>;
  apagar(calendarioId: string, eventoId: string): Promise<void>;
}

export interface OpcoesPlano {
  cores?: Record<string, string>;
  statusCancelada?: number[];
}

export interface Plano {
  criar: EventoGoogle[];
  atualizar: [string, EventoGoogle][];
  apagar: string[];
}

const doctoraliaIdDe = (e: EventoGoogle) => e.extendedProperties?.private?.doctoraliaId;

function corDe(agenda: string, cores: Record<string, string>): string | undefined {
  const a = agenda.toLowerCase();
  return Object.entries(cores).find(([k]) => a.includes(k))?.[1];
}

// "Ceccarelli, Miguel" → "Miguel Ceccarelli"
function nomeDe(agenda: string): string {
  const [sob, nome] = agenda.split(",").map((s) => s.trim().replace(/\s+/g, " "));
  return nome ? `${nome} ${sob}` : (sob ?? "");
}

function eventoDe(c: Consulta, agenda: string, cores: Record<string, string>): EventoGoogle {
  const prof = nomeDe(agenda);
  return {
    summary: `${prof} · ${c.paciente} — ${c.servico ?? "Consulta"}`,
    start: { dateTime: c.inicio, timeZone: TZ },
    end: { dateTime: c.fim, timeZone: TZ },
    colorId: corDe(agenda, cores),
    description: [
      `Profissional: ${prof}`,
      `Serviço: ${c.servico ?? "-"}`,
      c.convenio ? `Convênio: ${c.convenio}` : null,
      c.primeiraVez ? "Primeira vez na clínica" : null,
      c.sala ? `Sala: ${c.sala}` : null,
      "",
      "Copiado automaticamente do Doctoralia. Alterações devem ser feitas lá.",
    ]
      .filter((l) => l !== null)
      .join("\n"),
    extendedProperties: { private: { doctoraliaId: `c${c.id}` } },
  };
}

function eventoDeBloqueio(b: Bloqueio, nomes: Record<number, string>): EventoGoogle {
  const profs = [...new Set(b.agendaIds.map((id) => nomeDe(nomes[id] ?? String(id))))];
  return {
    summary: `Bloqueio · ${profs.join(", ") || "agenda"}${b.motivo ? ` — ${b.motivo}` : ""}`,
    start: b.diaInteiro ? { date: b.inicio.slice(0, 10) } : { dateTime: b.inicio, timeZone: TZ },
    end: b.diaInteiro ? { date: b.fim.slice(0, 10) } : { dateTime: b.fim, timeZone: TZ },
    colorId: "8",
    transparency: "transparent",
    extendedProperties: { private: { doctoraliaId: `b${b.id}` } },
  };
}

// O evento do Google difere do que o Doctoralia diz? (evita gravar à toa)
const instante = (t: DataHora) => new Date((t.dateTime ?? t.date)!).getTime();
const mudou = (g: EventoGoogle, e: EventoGoogle) =>
  g.summary !== e.summary ||
  (g.colorId ?? null) !== (e.colorId ?? null) ||
  (g.description ?? null) !== (e.description ?? null) ||
  instante(g.start) !== instante(e.start) ||
  instante(g.end) !== instante(e.end);

/**
 * Puro. Só considera eventos do Google que tenham doctoraliaId: um evento criado à mão
 * nunca é atualizado nem apagado.
 */
export function planejar(
  desejado: { consultas: Consulta[]; bloqueios: Bloqueio[]; nomes: Record<number, string> },
  existentes: EventoGoogle[],
  opcoes: OpcoesPlano = {},
): Plano {
  const cores = opcoes.cores ?? CORES_PADRAO;
  const canceladas = new Set(opcoes.statusCancelada ?? []);

  const desejados = new Map<string, EventoGoogle>();
  for (const c of desejado.consultas) {
    if (canceladas.has(c.status)) continue;
    const e = eventoDe(c, desejado.nomes[c.agendaId] ?? String(c.agendaId), cores);
    desejados.set(doctoraliaIdDe(e)!, e);
  }
  for (const b of desejado.bloqueios) {
    const e = eventoDeBloqueio(b, desejado.nomes);
    desejados.set(doctoraliaIdDe(e)!, e);
  }

  const espelhados = new Map<string, EventoGoogle>();
  for (const ev of existentes) {
    const id = doctoraliaIdDe(ev);
    if (id) espelhados.set(id, ev);
  }

  const plano: Plano = { criar: [], atualizar: [], apagar: [] };
  for (const [id, e] of desejados) {
    const atual = espelhados.get(id);
    if (!atual) plano.criar.push(e);
    else if (atual.id && mudou(atual, e)) plano.atualizar.push([atual.id, e]);
  }
  // Sumiu do Doctoralia (cancelada, apagada ou remarcada para fora da janela) → sai do Google.
  for (const [id, ev] of espelhados) if (!desejados.has(id) && ev.id) plano.apagar.push(ev.id);
  return plano;
}

const ymd = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: TZ });

export async function espelhar(
  agenda: Agenda,
  calendario: ClienteCalendario,
  cfg: { calendarioId: string; dias: number; cores?: Record<string, string>; statusCancelada?: number[] },
  agora: Date = new Date(),
): Promise<{ criar: number; atualizar: number; apagar: number }> {
  const de = ymd(agora);
  const ate = ymd(new Date(agora.getTime() + cfg.dias * 86400000));

  // Toda leitura vem antes de qualquer escrita: se a agenda rejeita, nada é tocado no calendário.
  const profissionais = await agenda.listarProfissionais();
  const nomes: Record<number, string> = Object.fromEntries(profissionais.map((p) => [p.agendaId, p.nome]));
  const { consultas, bloqueios } = await agenda.consultas({ de, ate });

  const existentes = await calendario.listar(
    cfg.calendarioId,
    new Date(`${de}T00:00:00-03:00`).toISOString(),
    new Date(`${ate}T23:59:59-03:00`).toISOString(),
  );

  const plano = planejar({ consultas, bloqueios, nomes }, existentes, cfg);

  const copiados = existentes.filter((e) => doctoraliaIdDe(e)).length;
  if (plano.apagar.length > LIMITE_APAGAR && plano.apagar.length > copiados / 2) {
    throw new Error(`espelho: apagaria ${plano.apagar.length} de ${copiados} eventos; abortado por segurança`);
  }

  for (const e of plano.criar) await calendario.criar(cfg.calendarioId, e);
  for (const [id, e] of plano.atualizar) await calendario.atualizar(cfg.calendarioId, id, e);
  for (const id of plano.apagar) await calendario.apagar(cfg.calendarioId, id).catch(() => {});

  return { criar: plano.criar.length, atualizar: plano.atualizar.length, apagar: plano.apagar.length };
}

/** OAuth do robô (google-oauth-client.json + google-token.json) ou conta de serviço (google-sa.json). */
export function criarClienteGoogle(pasta: string): ClienteCalendario | null {
  const arq = (n: string) => path.join(pasta, n);
  let auth;
  if (fs.existsSync(arq("google-token.json")) && fs.existsSync(arq("google-oauth-client.json"))) {
    const cli = JSON.parse(fs.readFileSync(arq("google-oauth-client.json"), "utf8"));
    const { client_id, client_secret } = cli.installed ?? cli.web;
    auth = new google.auth.OAuth2(client_id, client_secret);
    auth.setCredentials(JSON.parse(fs.readFileSync(arq("google-token.json"), "utf8")));
  } else if (fs.existsSync(arq("google-sa.json"))) {
    auth = new google.auth.GoogleAuth({
      keyFile: arq("google-sa.json"),
      scopes: ["https://www.googleapis.com/auth/calendar.events"],
    });
  } else {
    return null;
  }
  const cal = google.calendar({ version: "v3", auth });
  return {
    async listar(calendarId, timeMin, timeMax) {
      const todos: EventoGoogle[] = [];
      let pageToken: string | undefined;
      do {
        const { data } = await cal.events.list({
          calendarId,
          timeMin,
          timeMax,
          singleEvents: true,
          maxResults: 2500,
          pageToken,
          showDeleted: false,
        });
        todos.push(...((data.items ?? []) as EventoGoogle[]));
        pageToken = data.nextPageToken ?? undefined;
      } while (pageToken);
      return todos;
    },
    async criar(calendarId, evento) {
      await cal.events.insert({ calendarId, requestBody: evento });
    },
    async atualizar(calendarId, eventId, evento) {
      await cal.events.update({ calendarId, eventId, requestBody: evento });
    },
    async apagar(calendarId, eventId) {
      await cal.events.delete({ calendarId, eventId });
    },
  };
}
