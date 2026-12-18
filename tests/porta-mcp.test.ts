import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { criarAgendaFalsa, type AgendaFalsa } from "../src/agenda/falso.js";
import { ErroAgenda } from "../src/agenda/tipos.js";
import { criarAuditoria } from "../src/auditoria.js";
import type { Identidade } from "../src/permissoes.js";
import { criarFabricaMcp } from "../src/portas/mcp.js";

const dataEm = (dias: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(Date.now() + dias * 86400000));

let dir: string;
let arquivo: string;
let falsa: AgendaFalsa;
let auditoria: ReturnType<typeof criarAuditoria>;
const amanha = dataEm(1);
const horarios = [{ agendaId: 1, inicio: `${amanha}T09:00:00`, fim: `${amanha}T09:30:00` }];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mcp-"));
  arquivo = join(dir, "auditoria.jsonl");
  auditoria = criarAuditoria(arquivo);
  falsa = criarAgendaFalsa({ horarios });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

async function conectar(identidade: Identidade) {
  const servidor = criarFabricaMcp({ agenda: falsa, auditoria })(identidade);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await servidor.connect(st);
  const cliente = new Client({ name: "teste", version: "1.0.0" });
  await cliente.connect(ct);
  return cliente;
}
const id = (nivel: 1 | 2 | 3): Identidade => ({ id: "cred-teste", nivel, via: "chave" });
const linhas = async () => {
  await auditoria.descarregar();
  return (await readFile(arquivo, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
};

describe("porta MCP", () => {
  it("nível 1 lista só as 4 ferramentas de nível 1; nível 2 lista 6", async () => {
    const n1 = await (await conectar(id(1))).listTools();
    expect(n1.tools.map((t) => t.name)).toEqual([
      "listar_profissionais",
      "listar_servicos",
      "buscar_horarios_livres",
      "estado_do_acesso",
    ]);
    expect(n1.tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
    const n2 = await (await conectar(id(2))).listTools();
    expect(n2.tools).toHaveLength(6);
  });

  it("buscar_horarios_livres devolve os horários da agenda", async () => {
    const c = await conectar(id(1));
    const r = await c.callTool({
      name: "buscar_horarios_livres",
      arguments: { agenda_id: 1, servico_id: 5, de: amanha, ate: amanha },
    });
    expect(r.isError).toBeFalsy();
    expect((r.structuredContent as { horarios: unknown }).horarios).toEqual(horarios);
    expect(JSON.parse((r.content as { text: string }[])[0]!.text)).toEqual({ horarios });
  });

  it("ErroAgenda vira isError com 'CODIGO: mensagem'", async () => {
    falsa.falharCom(new ErroAgenda("SESSAO_EXPIRADA", "Sessão expirada."));
    const c = await conectar(id(1));
    const r = await c.callTool({ name: "listar_profissionais", arguments: {} });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0]!.text).toMatch(/^SESSAO_EXPIRADA: /);
  });

  it("erro inesperado: texto genérico e log sem mensagem nem entrada", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    falsa.falharCom(new TypeError("Maria de Teste 21999990000") as unknown as ErroAgenda);
    const c = await conectar(id(2));
    const r = await c.callTool({ name: "buscar_paciente", arguments: { termo: "maria" } });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0]!.text).toBe("DOCTORALIA_FORA: erro inesperado");
    expect(spy).toHaveBeenCalledTimes(1);
    const saida = spy.mock.calls[0]!.join(" ");
    expect(saida).toBe("[mcp] buscar_paciente TypeError");
    expect((await linhas())[0].resultado).toBe("DOCTORALIA_FORA");
  });

  it("uma linha de auditoria por chamada, porta mcp, sem dados de entrada", async () => {
    const c = await conectar(id(1));
    await c.callTool({ name: "listar_profissionais", arguments: {} });
    await c.callTool({
      name: "buscar_horarios_livres",
      arguments: { agenda_id: 1, servico_id: 5, de: amanha, ate: amanha },
    });
    const l = await linhas();
    expect(l).toHaveLength(2);
    expect(l[0]).toMatchObject({ quem: "cred-teste", porta: "mcp", operacao: "listar_profissionais", resultado: "ok" });
    expect(l[0].agendaId).toBeUndefined();
    expect(l[1]).toMatchObject({ operacao: "buscar_horarios_livres", resultado: "ok", agendaId: 1 });
    expect(typeof l[1].ms).toBe("number");
  });

  it("período inválido: ENTRADA_INVALIDA sem chamar a agenda, auditado", async () => {
    const c = await conectar(id(1));
    const r = await c.callTool({
      name: "buscar_horarios_livres",
      arguments: { agenda_id: 1, servico_id: 5, de: amanha, ate: dataEm(40) },
    });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0]!.text).toMatch(/^ENTRADA_INVALIDA: /);
    expect(falsa.chamadas).toEqual([]);
    expect((await linhas())[0].resultado).toBe("ENTRADA_INVALIDA");
  });

  it("nível 1 chamando ferramenta de nível 2 direto: recusa e agenda intocada", async () => {
    const c = await conectar(id(1));
    for (const [name, args] of [
      ["buscar_paciente", { termo: "maria" }],
      ["listar_consultas", { de: amanha, ate: amanha }],
    ] as const) {
      const r = await c.callTool({ name, arguments: args }).then(
        (x) => ({ erro: x.isError === true, texto: JSON.stringify(x.content) }),
        (e: unknown) => ({ erro: true, texto: String(e) }),
      );
      expect(r.erro, `${name}: ${r.texto}`).toBe(true);
    }
    expect(falsa.chamadas).toEqual([]);
  });

  it("entrada de tipo errado: o erro devolvido não repete os valores", async () => {
    const c = await conectar(id(2));
    const chamadas: [string, Record<string, unknown>][] = [
      ["buscar_paciente", { termo: 12345678901 }],
      ["buscar_horarios_livres", { agenda_id: "Paciente Teste Um", servico_id: 1, de: "2026-12-18", ate: "2026-12-19" }],
    ];
    for (const [name, args] of chamadas) {
      const texto = await c.callTool({ name, arguments: args }).then(
        (x) => { expect(x.isError).toBe(true); return JSON.stringify(x); },
        (e: unknown) => String(e) + JSON.stringify(e),
      );
      expect(texto).not.toContain("12345678901");
      expect(texto).not.toContain("Paciente Teste Um");
      expect(texto).toMatch(/validation error/i);
    }
    expect(falsa.chamadas).toEqual([]);
  });

  it("falha na auditoria não substitui o resultado da ferramenta", async () => {
    vi.spyOn(auditoria, "registrar").mockImplementation(() => { throw new Error("disco"); });
    const c = await conectar(id(1));
    const r = await c.callTool({ name: "listar_profissionais", arguments: {} });
    expect(r.isError).toBeFalsy();
  });
});
