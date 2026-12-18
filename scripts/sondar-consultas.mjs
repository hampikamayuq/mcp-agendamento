// Sonda de leitura: abre o perfil salvo COM janela e mostra como a interface do Doctoralia Pro
// pede agenda, profissionais, serviços e pacientes (método, URL com parâmetros e CHAVES do corpo).
// Nunca imprime valores do corpo nem o cabeçalho authorization.
import { chromium } from "playwright";
import path from "node:path";

const PASTA = process.env.PASTA_PERFIL || path.resolve("perfil");
const ALVOS = ["/api/schedules", "/api/v3/schedules", "/api/patients", "/api/rooms", "/api/facilities"];

console.log(
  "Abra o formulário de nova consulta, escolha um profissional e um serviço, digite um nome fictício (não use o de um paciente real) no campo de paciente e feche a janela.",
);

function chaves(valor, prefixo = "") {
  if (Array.isArray(valor)) return valor.length ? chaves(valor[0], `${prefixo}[]`) : [`${prefixo}[]`];
  if (valor && typeof valor === "object") {
    return Object.entries(valor).flatMap(([k, v]) => chaves(v, prefixo ? `${prefixo}.${k}` : k));
  }
  return [prefixo];
}

const ctx = await chromium.launchPersistentContext(PASTA, {
  channel: "chrome",
  headless: false,
  locale: "pt-BR",
});

ctx.on("response", async (resp) => {
  const req = resp.request();
  const url = req.url();
  if (!ALVOS.some((a) => url.includes(a))) return;
  console.log(`\n${req.method()} ${url}  -> ${resp.status()}`);
  try {
    const corpo = await resp.json();
    console.log("  chaves:", chaves(corpo).join(", "));
  } catch {
    console.log("  (corpo não é JSON)");
  }
});

const pagina = ctx.pages()[0] ?? (await ctx.newPage());
await pagina.goto("https://docplanner.doctoralia.com.br/#/calendar-clinic/day", {
  waitUntil: "domcontentloaded",
});

await new Promise((resolve) => ctx.on("close", resolve));
