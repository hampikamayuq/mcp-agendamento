// Sonda: com a sessão salva, abre a agenda sem janela e mostra COMO a página pede os
// eventos (corpo do pedido e nomes dos cabeçalhos — sem valores de token).
import { chromium } from "playwright";
import path from "node:path";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ctx = await chromium.launchPersistentContext(path.join(DIR, "perfil"), {
  channel: "chrome",
  headless: true,
  locale: "pt-BR",
});
const pagina = ctx.pages()[0] ?? (await ctx.newPage());

pagina.on("request", (req) => {
  if (!/\/api\/calendarevents$/.test(req.url().split("?")[0])) return;
  console.log("PEDIDO", req.method(), req.url());
  console.log("CABECALHOS", Object.keys(req.headers()).join(", "));
  const auth = req.headers()["authorization"];
  if (auth) console.log("AUTH tipo:", auth.split(" ")[0], "tamanho:", auth.length);
  console.log("CORPO", req.postData());
});

await pagina.goto(process.argv[2] || "https://docplanner.doctoralia.com.br/", { waitUntil: "domcontentloaded" });
await pagina.waitForTimeout(15000);
console.log("URL final:", pagina.url());
const precisaLogin = /login|signin|entrar/i.test(pagina.url());
console.log(precisaLogin ? "SESSAO: expirada (precisa logar)" : "SESSAO: ok");
await ctx.close();
