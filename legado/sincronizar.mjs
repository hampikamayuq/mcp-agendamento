// Copia a agenda do Doctoralia para UM calendário Google da clínica.
// Só ESCREVE no Google; nunca altera nada no Doctoralia.
//
//   node sincronizar.mjs            → simulação: mostra o que faria, não grava
//   node sincronizar.mjs --gravar   → grava de verdade
//
// Precisa de: GOOGLE_CALENDAR_ID no .env e acesso ao Google — google-oauth-client.json +
// google-token.json (gerado uma vez por `node autorizar.mjs`) ou google-sa.json.
// Cada evento leva o id do Doctoralia escondido (extendedProperties), então rodar de
// novo ATUALIZA em vez de duplicar, e consulta que sumiu do Doctoralia é apagada.
import fs from "node:fs";
import path from "node:path";
import { google } from "googleapis";
import { lerAgenda } from "./ler-agenda.mjs";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const GRAVAR = process.argv.includes("--gravar");
const TZ = "America/Sao_Paulo";
// O Doctoralia manda hora local sem fuso; fixar o fuso do processo faz a comparação
// dar o mesmo resultado aqui e numa VPS em UTC (senão tudo pareceria "mudado").
process.env.TZ = TZ;

for (const l of (fs.existsSync(path.join(DIR, ".env")) ? fs.readFileSync(path.join(DIR, ".env"), "utf8") : "").split("\n")) {
  const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const CAL = process.env.GOOGLE_CALENDAR_ID;
const DIAS = Number(process.env.DIAS || 30);

// Cor por profissional (paleta do Google Calendar, ids 1–11), pelo sobrenome.
const CORES = { ceccarelli: "9", galvez: "10", gálvez: "10", stohmann: "3", cabral: "6", andrade: "7", regina: "5" };
const corDe = (agenda) => {
  const a = agenda.toLowerCase();
  return Object.entries(CORES).find(([k]) => a.includes(k))?.[1];
};
// "Ceccarelli, Miguel" → "Miguel Ceccarelli"
const nomeDe = (agenda) => {
  const [sob, nome] = agenda.split(",").map((s) => s.trim().replace(/\s+/g, " "));
  return nome ? `${nome} ${sob}` : sob;
};

// Status do Doctoralia (número → texto). A tabela é preenchida conforme a equipe
// confirma na tela; código desconhecido aparece como "status N" em vez de chutado.
const STATUS = JSON.parse(process.env.STATUS_NOMES || "{}");
// Códigos que significam CANCELADA: o evento sai do Google. Vazio até confirmar.
const CANCELADAS = new Set((process.env.STATUS_CANCELADA || "").split(",").filter(Boolean).map(Number));

function eventoDe(c) {
  const prof = nomeDe(c.agenda);
  return {
    summary: `${prof} · ${c.paciente} — ${c.servico ?? "Consulta"}`,
    start: { dateTime: c.inicio, timeZone: TZ },
    end: { dateTime: c.fim, timeZone: TZ },
    colorId: corDe(c.agenda),
    description: [
      `Profissional: ${prof}`,
      `Serviço: ${c.servico ?? "-"}`,
      c.convenio ? `Convênio: ${c.convenio}` : null,
      c.primeiraVez ? "Primeira vez na clínica" : null,
      c.sala ? `Sala: ${c.sala}` : null,
      "",
      "Copiado automaticamente do Doctoralia. Alterações devem ser feitas lá.",
    ].filter((l) => l !== null).join("\n"),
    extendedProperties: { private: { doctoraliaId: `c${c.id}` } },
  };
}

function eventoDeBloqueio(b, agendas) {
  const profs = [...new Set((b.agendaIds ?? []).map((id) => nomeDe(agendas[id] ?? String(id))))];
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
const instante = (t) => new Date(t.dateTime ?? t.date).getTime();
const mudou = (g, e) =>
  g.summary !== e.summary ||
  (g.colorId ?? null) !== (e.colorId ?? null) ||
  (g.description ?? null) !== (e.description ?? null) ||
  instante(g.start) !== instante(e.start) ||
  instante(g.end) !== instante(e.end);

const agenda = await lerAgenda({ dias: DIAS });
const desejados = new Map();
for (const c of agenda.consultas) {
  if (CANCELADAS.has(c.status)) continue;
  const e = eventoDe(c);
  desejados.set(e.extendedProperties.private.doctoraliaId, e);
}
for (const b of agenda.bloqueios) {
  const e = eventoDeBloqueio(b, agenda.agendas);
  desejados.set(e.extendedProperties.private.doctoraliaId, e);
}
console.log(`Doctoralia: ${agenda.consultas.length} consultas, ${agenda.bloqueios.length} bloqueios (${agenda.de} → ${agenda.ate.slice(0, 10)})`);

// Acesso ao Google: OAuth do robô (google-oauth-client.json + google-token.json,
// gerado uma vez por `node autorizar.mjs`) ou, se a organização permitir, conta de
// serviço (google-sa.json).
const arq = (n) => path.join(DIR, n);
let auth = null;
if (fs.existsSync(arq("google-token.json")) && fs.existsSync(arq("google-oauth-client.json"))) {
  const cli = JSON.parse(fs.readFileSync(arq("google-oauth-client.json"), "utf8"));
  const { client_id, client_secret } = cli.installed ?? cli.web;
  auth = new google.auth.OAuth2(client_id, client_secret);
  auth.setCredentials(JSON.parse(fs.readFileSync(arq("google-token.json"), "utf8")));
} else if (fs.existsSync(arq("google-sa.json"))) {
  auth = new google.auth.GoogleAuth({ keyFile: arq("google-sa.json"), scopes: ["https://www.googleapis.com/auth/calendar.events"] });
}
if (!CAL || !auth) {
  console.log("Google ainda não configurado (falta autorizar com `node autorizar.mjs` ou GOOGLE_CALENDAR_ID no .env).");
  console.log(`Simulação: criaria ${desejados.size} eventos no calendário da clínica.`);
  process.exit(0);
}
const cal = google.calendar({ version: "v3", auth });

// O que já existe no Google, criado por este robô, dentro da janela lida.
const existentes = new Map();
let pageToken;
do {
  const { data } = await cal.events.list({
    calendarId: CAL, timeMin: new Date(agenda.de + "T00:00:00-03:00").toISOString(),
    timeMax: new Date(agenda.ate + "-03:00").toISOString(), singleEvents: true,
    maxResults: 2500, pageToken, showDeleted: false,
  });
  for (const ev of data.items ?? []) {
    const id = ev.extendedProperties?.private?.doctoraliaId;
    if (id) existentes.set(id, ev);
  }
  pageToken = data.nextPageToken;
} while (pageToken);

const criar = [], atualizar = [], apagar = [];
for (const [id, e] of desejados) {
  const atual = existentes.get(id);
  if (!atual) criar.push(e);
  else if (mudou(atual, e)) atualizar.push([atual.id, e]);
}
// Sumiu do Doctoralia (cancelada, apagada ou remarcada para fora da janela) → sai do Google.
for (const [id, ev] of existentes) if (!desejados.has(id)) apagar.push(ev.id);

console.log(`Google: criar ${criar.length}, atualizar ${atualizar.length}, apagar ${apagar.length}${GRAVAR ? "" : "  (simulação — use --gravar)"}`);
if (!GRAVAR) process.exit(0);

for (const e of criar) await cal.events.insert({ calendarId: CAL, requestBody: e });
for (const [id, e] of atualizar) await cal.events.update({ calendarId: CAL, eventId: id, requestBody: e });
for (const id of apagar) await cal.events.delete({ calendarId: CAL, eventId: id }).catch(() => {});
console.log("Feito.");
