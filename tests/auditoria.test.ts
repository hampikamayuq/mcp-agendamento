import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { criarAuditoria } from "../src/auditoria.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "auditoria-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const linhas = async (arquivo: string) =>
  (await readFile(arquivo, "utf8")).trim().split("\n");

describe("auditoria", () => {
  it("grava uma linha JSON por chamada, em ordem, com as chaves permitidas", async () => {
    const arquivo = join(dir, "a.jsonl");
    const aud = criarAuditoria(arquivo);
    aud.registrar({ quem: "robo", porta: "mcp", operacao: "listar_profissionais", resultado: "ok", ms: 12 });
    aud.registrar({ quem: "crm", porta: "http", operacao: "buscar_horarios_livres", resultado: "SEM_PERMISSAO", ms: 3, agendaId: 7 });
    await aud.descarregar();
    const ls = await linhas(arquivo);
    expect(ls).toHaveLength(2);
    const [a, b] = ls.map((l) => JSON.parse(l));
    expect(Object.keys(a).sort()).toEqual(["ms", "operacao", "porta", "quando", "quem", "resultado"].sort());
    expect(Number.isNaN(Date.parse(a.quando))).toBe(false);
    expect(a.operacao).toBe("listar_profissionais");
    expect(b.agendaId).toBe(7);
    expect(b.resultado).toBe("SEM_PERMISSAO");
  });

  it("o tipo não aceita campo de entrada livre", () => {
    const aud = criarAuditoria(join(dir, "b.jsonl"));
    aud.registrar({
      quem: "x", porta: "mcp", operacao: "o", resultado: "ok", ms: 1,
      // @ts-expect-error campo livre não é permitido
      termo: "maria",
    });
  });

  it("não grava campos extras mesmo se o tipo for burlado", async () => {
    const arquivo = join(dir, "c.jsonl");
    const aud = criarAuditoria(arquivo);
    const burlado = { quem: "x", porta: "mcp", operacao: "o", resultado: "ok", ms: 1, termo: "maria" } as unknown as Parameters<typeof aud.registrar>[0];
    aud.registrar(burlado);
    await aud.descarregar();
    const [l] = await linhas(arquivo);
    expect(JSON.parse(l!)).not.toHaveProperty("termo");
    expect(l).not.toContain("maria");
  });

  it("falha de gravação não lança, imprime uma linha sem o registro e a fila segue", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const aud = criarAuditoria(join(dir, "inexistente", "a.jsonl"));
    expect(() =>
      aud.registrar({ quem: "segredo-quem", porta: "mcp", operacao: "o", resultado: "ok", ms: 1 }),
    ).not.toThrow();
    await expect(aud.descarregar()).resolves.toBeUndefined();
    expect(erro).toHaveBeenCalledTimes(1);
    expect(erro).toHaveBeenCalledWith("[auditoria] falha ao gravar");
  });
});
