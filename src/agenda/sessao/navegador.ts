import fs from "node:fs";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";
import { ErroAgenda } from "../tipos.js";

export interface Navegador {
  pedir(
    metodo: "GET" | "POST" | "PATCH",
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

/** Primeira linha da mensagem, sem "Call log:", sem consulta de URL, até 200 caracteres. */
export function mensagemSegura(e: unknown): string {
  const bruta = e instanceof Error ? e.message : String(e);
  const semLog = bruta.split("Call log:")[0] ?? "";
  const primeira = semLog.split(/\r?\n/)[0] ?? "";
  return primeira.replace(/\?\S*/g, "").slice(0, 200);
}

/** Nunca corpo, URL com consulta ou cabeçalhos: só a mensagem segura, com prefixo fixo. */
function registrar(e: unknown): void {
  console.error(`[navegador] ${mensagemSegura(e)}`);
}

/** Devolve o JSON da resposta (null se 2xx sem corpo) ou lança o ErroAgenda certo. 401/403 e redirecionamento (login) = sessão caída. */
export function classificarResposta(status: number, corpo: string): unknown {
  if (status === 401 || status === 403 || (status >= 300 && status < 400)) throw new ErroAgenda("SESSAO_EXPIRADA", MSG_SESSAO);
  if (status < 200 || status >= 300) throw new ErroAgenda("DOCTORALIA_FORA", MSG_FORA);
  if (corpo.trim() === "") return null; // algumas gravações respondem 2xx sem corpo
  try {
    return JSON.parse(corpo);
  } catch {
    throw new ErroAgenda("DOCTORALIA_FORA", MSG_FORA);
  }
}

type Lancar = (pasta: string, opcoes: Parameters<typeof chromium.launchPersistentContext>[1]) => Promise<BrowserContext>;

export function abrirNavegador(pastaPerfil: string, lancar: Lancar = (p, o) => chromium.launchPersistentContext(p, o)): Navegador {
  let contexto: Promise<{ ctx: BrowserContext; pagina: Page }> | null = null;
  let cabecalhos: Promise<Record<string, string>> | null = null;
  let jaNavegou = false;
  let fechado = false;
  let ctxAtual: BrowserContext | null = null;
  // Erros que vieram de uma resposta HTTP (só esses justificam recarregar e repetir).
  const deResposta = new WeakSet<object>();

  function abrir() {
    if (fechado) return Promise.reject(new ErroAgenda("DOCTORALIA_FORA", MSG_FORA));
    contexto ??= (async () => {
      for (const f of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
        fs.rmSync(path.join(pastaPerfil, f), { force: true });
      }
      const ctx = await lancar(pastaPerfil, {
        channel: "chrome",
        headless: true,
        locale: "pt-BR",
      });
      if (fechado) {
        await ctx.close().catch(() => {});
        throw new Error("navegador fechado durante a abertura");
      }
      ctxAtual = ctx;
      // Chrome morto (queda, kill): esquece tudo para a próxima chamada relançar e recapturar.
      ctx.on("close", () => {
        if (ctxAtual !== ctx) return;
        ctxAtual = null;
        contexto = null;
        cabecalhos = null;
        jaNavegou = false;
      });
      return { ctx, pagina: ctx.pages()[0] ?? (await ctx.newPage()) };
    })().catch((e) => {
      registrar(e);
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
      } catch (e) {
        registrar(e); // a navegação falhou; o pedido abaixo não vai aparecer
      }
      const req = await pedido;
      if (!req) throw new ErroAgenda("SESSAO_EXPIRADA", MSG_SESSAO);
      const cab = req.headers();
      return Object.fromEntries(MANTER.filter((k) => cab[k]).map((k) => [k, cab[k]!]));
    })();
    return cabecalhos;
  }

  async function uma(
    metodo: "GET" | "POST" | "PATCH",
    caminho: string,
    opcoes?: { consulta?: Record<string, string>; corpo?: unknown },
  ): Promise<unknown> {
    const captura = capturar();
    // só descarta se ainda for a captura que falhou (várias falhas simultâneas = uma recarga)
    const descartar = () => {
      if (cabecalhos === captura) cabecalhos = null;
    };
    let headers: Record<string, string>;
    try {
      headers = await captura;
    } catch (e) {
      descartar();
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
        maxRedirects: 0,
      });
      status = res.status();
      corpo = await res.text();
    } catch (e) {
      registrar(e);
      throw new ErroAgenda("DOCTORALIA_FORA", MSG_FORA);
    }
    try {
      return classificarResposta(status, corpo);
    } catch (e) {
      if (e instanceof ErroAgenda && e.codigo === "SESSAO_EXPIRADA") {
        deResposta.add(e);
        descartar();
      }
      throw e;
    }
  }

  return {
    async pedir(metodo, caminho, opcoes) {
      try {
        return await uma(metodo, caminho, opcoes);
      } catch (e) {
        // Só repete se o Doctoralia respondeu 401/403/3xx; falha de captura (timeout) não: repetir custaria outros 45 s.
        if (!(e instanceof ErroAgenda) || e.codigo !== "SESSAO_EXPIRADA" || !deResposta.has(e)) throw e;
        // a captura já foi descartada em uma(); recarrega a página uma vez
        return uma(metodo, caminho, opcoes);
      }
    },
    async fechar() {
      fechado = true;
      const c = contexto;
      ctxAtual = null;
      contexto = null;
      cabecalhos = null;
      jaNavegou = false;
      if (c) await (await c.catch(() => null))?.ctx.close();
    },
  };
}
