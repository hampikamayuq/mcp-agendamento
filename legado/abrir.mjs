// Abre o Chrome com um perfil SÓ deste robô (pasta ./perfil). Você faz o login à mão;
// a sessão fica salva no perfil, então nas próximas vezes não precisa logar de novo.
// Enquanto a janela estiver aberta, as respostas JSON do Doctoralia são guardadas em
// ./captura (só nesta máquina) para descobrirmos como a agenda é carregada.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const CAPTURA = path.join(DIR, "captura");
fs.mkdirSync(CAPTURA, { recursive: true });
let n = 0;

const ctx = await chromium.launchPersistentContext(path.join(DIR, "perfil"), {
  channel: "chrome",
  headless: false,
  viewport: null,
  locale: "pt-BR",
});

ctx.on("response", async (res) => {
  try {
    const url = res.url();
    if (!/doctoralia|docplanner/i.test(url)) return;
    const tipo = res.headers()["content-type"] || "";
    if (!tipo.includes("json")) return;
    const corpo = await res.text();
    n += 1;
    const arq = String(n).padStart(4, "0") + ".json";
    fs.writeFileSync(path.join(CAPTURA, arq), corpo);
    const metodo = res.request().method();
    fs.appendFileSync(path.join(CAPTURA, "indice.tsv"),
      [arq, metodo, res.status(), url.split("?")[0], corpo.length].join("\t") + "\n");
  } catch {}
});

const pagina = ctx.pages()[0] ?? (await ctx.newPage());
await pagina.goto("https://pro.doctoralia.com.br/");
console.log("Janela aberta. Faça o login e abra a agenda. Feche a janela quando terminar.");
await new Promise((ok) => ctx.on("close", ok));
console.log(`Fechado. ${n} respostas JSON guardadas em ./captura`);
