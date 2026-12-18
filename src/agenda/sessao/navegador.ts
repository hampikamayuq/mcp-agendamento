import fs from "node:fs";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";
import { ErroAgenda } from "../tipos.js";

export interface Navegador {
  pedir(
    metodo: "GET" | "POST",
    caminho: string,
    opcoes?: { consulta?: Record<string, string>; corpo?: unknown },
  ): Promise<unknown>; // JSON já lido
  fechar(): Promise<void>;
}

const BASE = "https://docplanner.doctoralia.com.br";
const PAGINA = `${BASE}/#/calendar-clinic/day`;
const PEDIDO_DA_PAGINA = `${BASE}/api/calendarevents`;
const MANTER = [
  "authorization", "x-user-type", "one-user-id", "x-country-id",
  "x-clinic-size", "x-one-front-version", "accept", "content-type", "accept-language",
];

const MSG_SESSAO = "A agenda está indisponível no momento; a equipe foi avisada.";
const MSG_FORA = "O Doctoralia não respondeu; tente de novo em alguns minutos.";

/** Devolve o JSON da resposta ou lança o ErroAgenda certo. 401/403 = sessão caída. */
export function classificarResposta(status: number, corpo: string): unknown {
  if (status === 401 || status === 403) throw new ErroAgenda("SESSAO_EXPIRADA", MSG_SESSAO);
  if (status < 200 || status >= 300) throw new ErroAgenda("DOCTORALIA_FORA", MSG_FORA);
  try {
    return JSON.parse(corpo);
  } catch {
    throw new ErroAgenda("DOCTORALIA_FORA", MSG_FORA);
  }
}

export function abrirNavegador(pastaPerfil: string): Navegador {
  let contexto: Promise<{ ctx: BrowserContext; pagina: Page }> | null = null;
  let cabecalhos: Promise<Record<string, string>> | null = null;
  let jaNavegou = false;

  function abrir() {
    contexto ??= (async () => {
      for (const f of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
        fs.rmSync(path.join(pastaPerfil, f), { force: true });
      }
      const ctx = await chromium.launchPersistentContext(pastaPerfil, {
        channel: "chrome",
        headless: true,
        locale: "pt-BR",
      });
      return { ctx, pagina: ctx.pages()[0] ?? (await ctx.newPage()) };
    })().catch(() => {
      contexto = null;
      throw new ErroAgenda("DOCTORALIA_FORA", MSG_FORA);
    });
    return contexto;
  }

  function capturar() {
    cabecalhos ??= (async () => {
      const { pagina } = await abrir();
      // A própria página pede a agenda ao carregar; pegamos os cabeçalhos desse pedido.
      const pedido = pagina
        .waitForRequest((r) => r.url().split("?")[0] === PEDIDO_DA_PAGINA, { timeout: 45000 })
        .catch(() => null);
      try {
        if (jaNavegou) await pagina.reload();
        else await pagina.goto(PAGINA);
        jaNavegou = true;
      } catch {
        // a navegação falhou; o pedido abaixo não vai aparecer
      }
      const req = await pedido;
      if (!req) throw new ErroAgenda("SESSAO_EXPIRADA", MSG_SESSAO);
      const cab = req.headers();
      return Object.fromEntries(MANTER.filter((k) => cab[k]).map((k) => [k, cab[k]!]));
    })();
    return cabecalhos;
  }

  async function uma(
    metodo: "GET" | "POST",
    caminho: string,
    opcoes?: { consulta?: Record<string, string>; corpo?: unknown },
  ): Promise<unknown> {
    let headers: Record<string, string>;
    try {
      headers = await capturar();
    } catch (e) {
      cabecalhos = null;
      throw e;
    }
    const { ctx } = await abrir();
    let status: number;
    let corpo: string;
    try {
      const res = await ctx.request.fetch(BASE + caminho, {
        method: metodo,
        headers,
        params: opcoes?.consulta,
        data: opcoes?.corpo,
        timeout: 30000,
      });
      status = res.status();
      corpo = await res.text();
    } catch (e) {
      throw new ErroAgenda("DOCTORALIA_FORA", MSG_FORA);
    }
    return classificarResposta(status, corpo);
  }

  return {
    async pedir(metodo, caminho, opcoes) {
      try {
        return await uma(metodo, caminho, opcoes);
      } catch (e) {
        if (!(e instanceof ErroAgenda) || e.codigo !== "SESSAO_EXPIRADA") throw e;
        cabecalhos = null; // descarta e recarrega a página uma vez
        return uma(metodo, caminho, opcoes);
      }
    },
    async fechar() {
      const c = contexto;
      contexto = null;
      cabecalhos = null;
      jaNavegou = false;
      if (c) await (await c.catch(() => null))?.ctx.close();
    },
  };
}
