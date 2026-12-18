// Login ASSISTIDO no Doctoralia, numa janela no computador (com uma pessoa olhando).
// Preenche e-mail e senha e clica em "Entrar". A verificação anti-robô, se pedir algo, é
// resolvida por quem está na frente da tela. Se o Doctoralia mandar código por e-mail, o
// robô busca no Gmail PELA VPS (a senha de app fica só lá) e digita sozinho; se não achar
// o campo, mostra o código no terminal para digitar à mão.
//
// Chamado por scripts/relogar-daqui.sh. Lê DOCTORALIA_EMAIL do .env (na raiz do projeto); a senha vem de
// DOCTORALIA_SENHA (o relogar-daqui.sh pergunta sem mostrar na tela).
import { chromium } from "playwright";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// Raiz do projeto (a pasta acima de scripts/).
const DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
for (const l of (fs.existsSync(path.join(DIR, ".env")) ? fs.readFileSync(path.join(DIR, ".env"), "utf8") : "").split("\n")) {
  const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const VPS = process.env.VPS;
if (!VPS) {
  console.error("Erro: informe o endereço da VPS na variável VPS (ex.: VPS=usuario@SEU_SERVIDOR).");
  process.exit(1);
}
// O buscador de código do Gmail continua na pasta antiga da VPS (não foi portado nesta etapa).
const PEGAR_CODIGO = process.env.PEGAR_CODIGO || "/home/robo/doctoralia-sync/pegar-codigo.mjs";
const PERFIL = process.env.PERFIL || path.join(DIR, "perfil");
const APP = "https://docplanner.doctoralia.com.br/#/calendar-clinic/day";
const API = "https://docplanner.doctoralia.com.br/api/calendarevents";
const email = process.env.DOCTORALIA_EMAIL;
const senha = process.env.DOCTORALIA_SENHA;

const CAMPO_CODIGO = [
  'input[autocomplete="one-time-code"]', 'input[name*="code" i]', 'input[id*="code" i]',
  'input[name*="codigo" i]', 'input[name*="token" i]', 'input[inputmode="numeric"]',
];

function pegarCodigoNaVps(desde) {
  return new Promise((ok) => {
    execFile("ssh", ["-o", "BatchMode=yes", VPS,
      `sudo -u robo node ${PEGAR_CODIGO} ${desde.toISOString()}`],
      { timeout: 180000 }, (erro, saida) => ok(erro ? null : (saida.trim().match(/\d{4,8}/) || [null])[0]));
  });
}

const visivel = async (p, s) => p.locator(s).first().isVisible().catch(() => false);

for (const f of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) fs.rmSync(path.join(PERFIL, f), { force: true });
const ctx = await chromium.launchPersistentContext(PERFIL, { channel: "chrome", headless: false, viewport: null, locale: "pt-BR" });
const pagina = ctx.pages()[0] ?? (await ctx.newPage());
let logado = false, fechada = false, clicou = null, buscando = false, codigo = null, digitado = false;
pagina.on("request", (r) => { if (r.url().split("?")[0] === API) logado = true; });
ctx.on("close", () => { fechada = true; });

await pagina.goto(APP, { waitUntil: "domcontentloaded" }).catch(() => {});
if (!senha) console.log("Sem senha no terminal: digite a senha na janela e clique em Entrar.");
const limite = Date.now() + 10 * 60000;
while (!logado && !fechada && Date.now() < limite) {
  await pagina.waitForTimeout(1500).catch(() => {});
  if (fechada) break;
  try {
    // E-mail e senha
    if (await visivel(pagina, "#username")) {
      if (email && !(await pagina.inputValue("#username"))) await pagina.fill("#username", email);
      if (senha && (await visivel(pagina, "#password")) && !(await pagina.inputValue("#password"))) {
        await pagina.fill("#password", senha);
        if (!clicou) {
          clicou = new Date();
          await pagina.click('button:has-text("Entrar")');
          console.log("Entrar clicado. Se aparecer uma verificação na janela, resolva por lá.");
        }
      }
    }
    // Depois de entrar (ou assim que aparece um campo de código, se a senha foi digitada à
    // mão na janela), a VPS busca o código no Gmail do robô.
    let campoDeCodigo = false;
    for (const s of CAMPO_CODIGO) if (await visivel(pagina, s)) { campoDeCodigo = true; break; }
    if ((clicou || campoDeCodigo) && !buscando) {
      buscando = true;
      const desde = clicou ? new Date(clicou.getTime() - 30000) : new Date(Date.now() - 3 * 60000);
      pegarCodigoNaVps(desde).then((c) => {
        codigo = c;
        if (!c) buscando = false; // nada chegou no prazo: tenta de novo se ainda precisar
        if (c && !digitado && !logado) console.log(`Código recebido no Gmail do robô: ${c} (vou digitar; se não conseguir, digite na janela).`);
      });
    }
    if (codigo && !digitado) {
      for (const s of CAMPO_CODIGO) {
        if (await visivel(pagina, s)) {
          const casas = pagina.locator('input[maxlength="1"]');
          if ((await casas.count()) >= 4) for (let i = 0; i < codigo.length; i++) await casas.nth(i).fill(codigo[i]);
          else await pagina.fill(s, codigo);
          const lembrar = pagina.locator('input[type="checkbox"]').first();
          if (await lembrar.isVisible().catch(() => false)) await lembrar.check().catch(() => {});
          const botao = pagina.locator('button:has-text("Confirmar"), button:has-text("Verificar"), button:has-text("Continuar"), button:has-text("Entrar")').first();
          if (await botao.isVisible().catch(() => false)) await botao.click(); else await pagina.keyboard.press("Enter");
          digitado = true;
          console.log("Código digitado.");
          break;
        }
      }
    }
  } catch {
    // a página trocou no meio da leitura; tenta de novo na próxima volta
  }
}

if (logado) {
  console.log("Login feito: a agenda carregou. Fechando a janela…");
  await pagina.waitForTimeout(4000).catch(() => {});
}
await ctx.close().catch(() => {});
if (!logado) { console.error("A agenda não carregou (janela fechada ou tempo esgotado)."); process.exit(1); }
