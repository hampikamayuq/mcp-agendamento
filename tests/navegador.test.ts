import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { abrirNavegador } from "../src/agenda/sessao/navegador.js";

/** Chrome falso: contexto com eventos "close", página que "carrega" e pedidos HTTP controláveis. */
function criarFalso(opcoes: { capturaFalha?: boolean; status?: () => number } = {}) {
  const ctxs: { fechar(): void }[] = [];
  const contagem = { lancamentos: 0, goto: 0, reload: 0, fetch: 0 };
  const lancar = vi.fn(async () => {
    contagem.lancamentos++;
    const ouvintes: Record<string, (() => void)[]> = {};
    const pagina = {
      waitForRequest: () =>
        opcoes.capturaFalha
          ? Promise.reject(new Error("timeout"))
          : Promise.resolve({ headers: () => ({ authorization: "x", accept: "application/json" }) }),
      goto: async () => {
        contagem.goto++;
      },
      reload: async () => {
        contagem.reload++;
      },
    };
    const ctx = {
      pages: () => [pagina],
      newPage: async () => pagina,
      on: (ev: string, f: () => void) => {
        (ouvintes[ev] ??= []).push(f);
      },
      close: async () => {
        for (const f of ouvintes.close ?? []) f();
      },
      request: {
        fetch: async () => {
          contagem.fetch++;
          return { status: () => opcoes.status?.() ?? 200, text: async () => "[]" };
        },
      },
    };
    ctxs.push({ fechar: () => void ctx.close() });
    return ctx as never;
  });
  return { lancar, ctxs, contagem };
}

let pasta: string;
beforeEach(async () => {
  pasta = await mkdtemp(join(tmpdir(), "nav-"));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(pasta, { recursive: true, force: true });
});

describe("navegador", () => {
  it("relança o Chrome e refaz a captura depois que o contexto fecha sozinho", async () => {
    const f = criarFalso();
    const nav = abrirNavegador(pasta, f.lancar);
    await nav.pedir("GET", "/a");
    expect(f.contagem).toMatchObject({ lancamentos: 1, goto: 1, reload: 0 });
    f.ctxs[0]!.fechar(); // queda do Chrome
    await nav.pedir("GET", "/a");
    expect(f.contagem.lancamentos).toBe(2);
    expect(f.contagem.goto).toBe(2); // nova navegação, não reload de página morta
    expect(f.contagem.reload).toBe(0);
    await nav.fechar();
  });

  it("fechar() não dispara relançamento", async () => {
    const f = criarFalso();
    const nav = abrirNavegador(pasta, f.lancar);
    await nav.pedir("GET", "/a");
    await nav.fechar();
    await expect(nav.pedir("GET", "/a")).rejects.toMatchObject({ codigo: "DOCTORALIA_FORA" });
    expect(f.contagem.lancamentos).toBe(1);
  });

  it("falha de captura (timeout) não é repetida dentro do mesmo pedido", async () => {
    const f = criarFalso({ capturaFalha: true });
    const nav = abrirNavegador(pasta, f.lancar);
    await expect(nav.pedir("GET", "/a")).rejects.toMatchObject({ codigo: "SESSAO_EXPIRADA" });
    expect(f.contagem.goto).toBe(1);
    expect(f.contagem.reload).toBe(0);
    await nav.fechar();
  });

  it("401 do Doctoralia recarrega a página e tenta uma vez mais", async () => {
    let n = 0;
    const f = criarFalso({ status: () => (n++ === 0 ? 401 : 200) });
    const nav = abrirNavegador(pasta, f.lancar);
    await expect(nav.pedir("GET", "/a")).resolves.toEqual([]);
    expect(f.contagem.goto + f.contagem.reload).toBe(2);
    expect(f.contagem.fetch).toBe(2);
    await nav.fechar();
  });
});
