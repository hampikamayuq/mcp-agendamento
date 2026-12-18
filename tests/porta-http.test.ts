import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { criarAgendaFalsa, type AgendaFalsa } from "../src/agenda/falso.js";
import { ErroAgenda, type Agenda } from "../src/agenda/tipos.js";
import { criarAuditoria } from "../src/auditoria.js";
import type { Identidade, Verificador } from "../src/permissoes.js";
import { criarRotasHttp } from "../src/portas/http.js";

const dataEm = (dias: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(Date.now() + dias * 86400000));

const tokens: Record<string, Identidade> = {
  t1: { id: "cred-n1", nivel: 1, via: "chave" },
  t2: { id: "cred-n2", nivel: 2, via: "chave" },
};
const verificador: Verificador = { verificar: async (t) => tokens[t] ?? null };

let dir: string;
let arquivo: string;
let falsa: AgendaFalsa;
let auditoria: ReturnType<typeof criarAuditoria>;
const amanha = dataEm(1);

function montar(agenda: Agenda = falsa, preAnalisador = false) {
  const app = express();
  if (preAnalisador) app.use(express.json());
  app.use(criarRotasHttp({ agenda, auditoria, verificador }));
  return app;
}
const linhas = async () => {
  await auditoria.descarregar();
  const t = (await readFile(arquivo, "utf8").catch(() => "")).trim();
  return t ? t.split("\n").map((l) => JSON.parse(l)) : [];
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "http-"));
  arquivo = join(dir, "auditoria.jsonl");
  auditoria = criarAuditoria(arquivo);
  falsa = criarAgendaFalsa({
    profissionais: [
      { agendaId: 1, nome: "Profissional Ficticio", especialidade: null, unidade: "Unidade Ficticia", unidadeId: 1, teleconsulta: false },
    ],
    servicos: { 1: [{ id: 5, nome: "Consulta Ficticia", duracaoMin: 30, preco: null }] },
    horarios: [{ agendaId: 1, inicio: `${amanha}T09:00:00`, fim: `${amanha}T09:30:00` }],
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("porta HTTP", () => {
  it("GET /saude é público e não toca na agenda", async () => {
    const r = await request(montar()).get("/saude");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true });
    expect(falsa.chamadas).toHaveLength(0);
  });

  it("sem token, token vazio ou inválido: 401 com WWW-Authenticate, sem auditoria", async () => {
    const app = montar();
    for (const h of [undefined, "Bearer ", "Bearer errado", "Basic abc"]) {
      const req = request(app).post("/api/v1/listar_profissionais");
      const r = await (h === undefined ? req : req.set("Authorization", h));
      expect(r.status).toBe(401);
      expect(r.headers["www-authenticate"]).toBe("Bearer");
      expect(r.headers["cache-control"]).toBe("no-store");
      expect(r.body).toEqual({
        ok: false,
        erro: { codigo: "SEM_PERMISSAO", mensagem: expect.any(String) },
      });
    }
    expect(await linhas()).toEqual([]);
    expect(falsa.chamadas).toHaveLength(0);
  });

  it("Bearer sem diferenciar maiúsculas; 200 com { ok, dados } e no-store", async () => {
    const r = await request(montar())
      .post("/api/v1/buscar_horarios_livres")
      .set("Authorization", "bEaReR t1")
      .send({ agenda_id: 1, servico_id: 5, de: amanha, ate: amanha });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.dados.horarios).toHaveLength(1);
    expect(r.headers["cache-control"]).toBe("no-store");
  });

  it("Review Focus 3: nível 1 em buscar_paciente → 403 e agenda sem chamadas", async () => {
    const r = await request(montar())
      .post("/api/v1/buscar_paciente")
      .set("Authorization", "Bearer t1")
      .send({ termo: "Fulano Ficticio" });
    expect(r.status).toBe(403);
    expect(r.body.erro.codigo).toBe("SEM_PERMISSAO");
    expect(falsa.chamadas).toHaveLength(0);
    const [l] = await linhas();
    expect(l).toMatchObject({ quem: "cred-n1", porta: "http", operacao: "buscar_paciente", resultado: "SEM_PERMISSAO" });
    expect(JSON.stringify(l)).not.toContain("Ficticio");
  });

  it("nível 2 chama buscar_paciente com sucesso", async () => {
    const r = await request(montar())
      .post("/api/v1/buscar_paciente")
      .set("Authorization", "Bearer t2")
      .send({ termo: "abc" });
    expect(r.status).toBe(200);
    expect(r.body.dados).toHaveProperty("pacientes");
  });

  it("operação desconhecida → 404 NAO_ENCONTRADO, auditada sem o nome", async () => {
    const r = await request(montar()).post("/api/v1/nao_existe_joao").set("Authorization", "Bearer t1").send({});
    expect(r.status).toBe(404);
    expect(r.body.erro.codigo).toBe("NAO_ENCONTRADO");
    const [l] = await linhas();
    expect(l.operacao).toBe("desconhecida");
    expect(JSON.stringify(l)).not.toContain("joao");
  });

  it("entrada inválida → 400 ENTRADA_INVALIDA sem chamar a agenda", async () => {
    const r = await request(montar())
      .post("/api/v1/buscar_horarios_livres")
      .set("Authorization", "Bearer t1")
      .send({ agenda_id: 1, servico_id: 5, de: amanha, ate: dataEm(40) });
    expect(r.status).toBe(400);
    expect(r.body.erro.codigo).toBe("ENTRADA_INVALIDA");
    expect(r.body.erro.mensagem).toContain("14");
    expect(falsa.chamadas).toHaveLength(0);
  });

  it("corpo que não é JSON → 400 com mensagem fixa (sem eco) e auditado", async () => {
    const r = await request(montar())
      .post("/api/v1/listar_servicos")
      .set("Authorization", "Bearer t1")
      .set("Content-Type", "application/json")
      .send('{"agenda_id": SEGREDO-paciente');
    expect(r.status).toBe(400);
    expect(r.body.erro.codigo).toBe("ENTRADA_INVALIDA");
    expect(JSON.stringify(r.body)).not.toContain("SEGREDO");
    expect(r.headers["cache-control"]).toBe("no-store");
    const [l] = await linhas();
    expect(l).toMatchObject({ operacao: "listar_servicos", resultado: "ENTRADA_INVALIDA" });
  });

  it("corpo malformado sem token continua 401 (não é lido)", async () => {
    const r = await request(montar())
      .post("/api/v1/listar_servicos")
      .set("Content-Type", "application/json")
      .send("{ruim");
    expect(r.status).toBe(401);
  });

  it("funciona se o app já instalou um analisador de JSON", async () => {
    const r = await request(montar(falsa, true))
      .post("/api/v1/listar_servicos")
      .set("Authorization", "Bearer t1")
      .send({ agenda_id: 1 });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
  });

  it("ErroAgenda de SESSAO_EXPIRADA e DOCTORALIA_FORA → 503", async () => {
    for (const codigo of ["SESSAO_EXPIRADA", "DOCTORALIA_FORA"] as const) {
      const agenda = { ...falsa, listarProfissionais: async () => { throw new ErroAgenda(codigo, "msg segura"); } } as Agenda;
      const r = await request(montar(agenda)).post("/api/v1/listar_profissionais").set("Authorization", "Bearer t1").send({});
      expect(r.status).toBe(503);
      expect(r.body.erro).toEqual({ codigo, mensagem: "msg segura" });
    }
  });

  it("erro inesperado → 503 DOCTORALIA_FORA fixo; log só com o nome do erro", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const agenda = {
      ...falsa,
      listarProfissionais: async () => { throw new TypeError("Paciente Fulano 11999990000"); },
    } as Agenda;
    const r = await request(montar(agenda)).post("/api/v1/listar_profissionais").set("Authorization", "Bearer t1").send({});
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ ok: false, erro: { codigo: "DOCTORALIA_FORA", mensagem: "erro inesperado" } });
    expect(log).toHaveBeenCalledWith("[http] listar_profissionais TypeError");
    expect(JSON.stringify(log.mock.calls)).not.toContain("Fulano");
    const [l] = await linhas();
    expect(l.resultado).toBe("DOCTORALIA_FORA");
  });

  it("Authorization nunca é registrado", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const agenda = { ...falsa, listarProfissionais: async () => { throw new Error("x"); } } as Agenda;
    await request(montar(agenda)).post("/api/v1/listar_profissionais").set("Authorization", "Bearer t1").send({});
    await auditoria.descarregar();
    expect(JSON.stringify(log.mock.calls)).not.toContain("t1");
    expect(await readFile(arquivo, "utf8")).not.toContain("Bearer");
  });

  it("GET /api/v1/operacoes: nível 1 lista 4, nível 2 lista 6, com JSON Schema", async () => {
    const app = montar();
    const r1 = await request(app).get("/api/v1/operacoes").set("Authorization", "Bearer t1");
    expect(r1.status).toBe(200);
    expect(r1.headers["cache-control"]).toBe("no-store");
    const ops = r1.body.dados.operacoes;
    expect(ops.map((o: { nome: string }) => o.nome)).toEqual([
      "listar_profissionais",
      "listar_servicos",
      "buscar_horarios_livres",
      "estado_do_acesso",
    ]);
    expect(ops[1].entrada.type).toBe("object");
    expect(ops[1].entrada.properties).toHaveProperty("agenda_id");
    expect(typeof ops[1].descricao).toBe("string");
    const r2 = await request(app).get("/api/v1/operacoes").set("Authorization", "Bearer t2");
    expect(r2.body.dados.operacoes).toHaveLength(6);
    expect((await request(app).get("/api/v1/operacoes")).status).toBe(401);
  });

  it("audita chamadas autenticadas com quem, porta, resultado e agendaId", async () => {
    await request(montar()).post("/api/v1/listar_servicos").set("Authorization", "Bearer t1").send({ agenda_id: 1 });
    const [l] = await linhas();
    expect(l).toMatchObject({ quem: "cred-n1", porta: "http", operacao: "listar_servicos", resultado: "ok", agendaId: 1 });
  });
});
