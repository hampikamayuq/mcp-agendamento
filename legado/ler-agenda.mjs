// Lê a agenda do Doctoralia Pro com a sessão salva em ./perfil, SEM janela.
// Não guarda senha: usa a sessão do navegador do robô e o mesmo pedido que a
// própria página faz (POST /api/calendarevents), com o token que a página usa.
//
// Uso: node ler-agenda.mjs [dias=14]   → grava agenda.json e imprime só contagens.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const DIAS = Number(process.argv[2] || 14);
const API = "https://docplanner.doctoralia.com.br/api/calendarevents";

export async function lerAgenda({ dias = DIAS } = {}) {
  for (const f of ["SingletonLock", "SingletonSocket", "SingletonCookie"])
    fs.rmSync(path.join(DIR, "perfil", f), { force: true });
  const ctx = await chromium.launchPersistentContext(path.join(DIR, "perfil"), {
    channel: "chrome", headless: true, locale: "pt-BR",
  });
  try {
    const pagina = ctx.pages()[0] ?? (await ctx.newPage());
    // A própria página pede a agenda ao abrir; pegamos os cabeçalhos desse pedido.
    const pedido = pagina.waitForRequest((r) => r.url().split("?")[0] === API, { timeout: 45000 })
      .catch(() => null);
    await pagina.goto("https://docplanner.doctoralia.com.br/#/calendar-clinic/day");
    const req = await pedido;
    if (!req) throw new Error("SESSAO_EXPIRADA: a agenda não carregou — é preciso logar de novo (node abrir.mjs)");
    const cab = req.headers();
    const manter = ["authorization", "x-user-type", "one-user-id", "x-country-id",
      "x-clinic-size", "x-one-front-version", "accept", "content-type", "accept-language"];
    const headers = Object.fromEntries(manter.filter((k) => cab[k]).map((k) => [k, cab[k]]));

    const hoje = new Date();
    const ymd = (d) => d.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
    const fim = new Date(hoje.getTime() + dias * 86400000);
    const corpo = { from: ymd(hoje), to: ymd(fim) + "T23:59:59", schedules: [] };
    const res = await ctx.request.post(API, { headers, data: corpo });
    if (!res.ok()) throw new Error(`Doctoralia respondeu ${res.status()}`);
    const d = await res.json();

    const agendas = Object.fromEntries(Object.values(d.schedules ?? {}).map((s) => [s.id, s.displayName || s.name]));
    const consultas = (d.appointments ?? []).filter((a) => !a.fake).map((a) => ({
      id: a.id,
      inicio: a.start,
      fim: a.end,
      agendaId: a.scheduleId,
      agenda: agendas[a.scheduleId] ?? String(a.scheduleId),
      paciente: a.title,
      servico: a.serviceName,
      convenio: a.insuranceName,
      status: a.status,
      comparecimento: a.attendance,
      primeiraVez: a.isPatientFirstTime,
      sala: a.roomName,
      observacoes: a.comments,
    }));
    const bloqueios = (d.blocks ?? []).map((b) => ({
      id: b.id, inicio: b.start, fim: b.end, diaInteiro: b.allDay,
      agendaIds: b.relatedSchedules, motivo: b.comments,
    }));
    return { lidoEm: new Date().toISOString(), de: corpo.from, ate: corpo.to, agendas, consultas, bloqueios };
  } finally {
    await ctx.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = await lerAgenda();
  fs.writeFileSync(path.join(DIR, "agenda.json"), JSON.stringify(r, null, 1));
  const porAgenda = {};
  for (const c of r.consultas) porAgenda[c.agenda] = (porAgenda[c.agenda] ?? 0) + 1;
  console.log(`Período ${r.de} → ${r.ate}: ${r.consultas.length} consultas, ${r.bloqueios.length} bloqueios`);
  console.log("Agendas:", Object.values(r.agendas).join(" | "));
  console.log("Consultas por agenda:", porAgenda);
  const st = {}; for (const c of r.consultas) st[c.status] = (st[c.status] ?? 0) + 1;
  console.log("Códigos de status:", st);
}
