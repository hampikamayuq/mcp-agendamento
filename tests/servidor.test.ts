import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { criarAgendaFalsa } from "../src/agenda/falso.js";
import { criarAuditoria } from "../src/auditoria.js";
import { carregarConfig, type Config } from "../src/config.js";
import { criarVerificador, gerarChave } from "../src/permissoes.js";
import { criarApp, deveEspelhar, enderecosEscuta, prepararCliente } from "../src/servidor.js";

const dataEm = (dias: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(Date.now() + dias * 86400000));

let dir: string;
let auditoria: ReturnType<typeof criarAuditoria>;
const k1 = gerarChave();
const k2 = gerarChave();
const verificador = criarVerificador(
  {
    chaves: [
      { id: "cred-n1", sha256: k1.sha256, nivel: 1 },
      { id: "cred-n2", sha256: k2.sha256, nivel: 2 },
    ],
    emails: {},
  },
  null,
);

function config(extra: Record<string, string> = {}): Config {
  return carregarConfig({ URL_PUBLICA: "https://agenda.exemplo.test", ...extra });
}
function montar(extra: Record<string, string> = {}) {
  const agenda = criarAgendaFalsa({
    profissionais: [
      { agendaId: 1, nome: "Profissional Ficticio", especialidade: null, unidade: "Unidade Ficticia", unidadeId: 1, teleconsulta: false },
    ],
  });
  return criarApp(config(extra), agenda, { verificador, auditoria });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "srv-"));
  auditoria = criarAuditoria(join(dir, "auditoria.jsonl"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const MCP = { Accept: "application/json, text/event-stream", "Content-Type": "application/json" };

describe("servidor", () => {
  it("GET /saude → 200", async () => {
    const r = await request(montar()).get("/saude");
    expect(r.status).toBe(200);
  });

  it("POST /mcp sem token → 401 com WWW-Authenticate: Bearer", async () => {
    const r = await request(montar()).post("/mcp").set(MCP).send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(r.status).toBe(401);
    expect(r.headers["www-authenticate"]).toBe("Bearer");
    const inv = await request(montar()).post("/mcp").set(MCP).set("Authorization", "Bearer agd_errada").send({});
    expect(inv.status).toBe(401);
  });

  it("com oauth configurado, o 401 aponta para os metadados de recurso protegido, que são publicados", async () => {
    const app = montar({ OAUTH_EMISSOR: "https://emissor.exemplo.test/", OAUTH_AUDIENCIA: "aud" });
    const r = await request(app).post("/mcp").set(MCP).send({});
    expect(r.status).toBe(401);
    const url = "https://agenda.exemplo.test/.well-known/oauth-protected-resource/mcp";
    expect(r.headers["www-authenticate"]).toBe(`Bearer resource_metadata="${url}"`);
    const meta = await request(app).get("/.well-known/oauth-protected-resource/mcp");
    expect(meta.status).toBe(200);
    expect(meta.body).toMatchObject({
      resource: "https://agenda.exemplo.test/mcp",
      authorization_servers: ["https://emissor.exemplo.test"],
    });
  });

  it("sem oauth configurado não há metadados de recurso protegido", async () => {
    const r = await request(montar()).get("/.well-known/oauth-protected-resource/mcp");
    expect(r.status).toBe(404);
  });

  it("initialize + tools/list por HTTP com chave de nível 1 → 4 ferramentas; nível 2 → 6", async () => {
    const servidor: Server = await new Promise((r) => {
      const s = montar().listen(0, "127.0.0.1", () => r(s));
    });
    try {
      const url = new URL(`http://127.0.0.1:${(servidor.address() as AddressInfo).port}/mcp`);
      for (const [chave, n] of [[k1.chave, 4], [k2.chave, 6]] as const) {
        const cliente = new Client({ name: "teste", version: "1.0.0" });
        await cliente.connect(
          new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${chave}` } } }),
        );
        expect((await cliente.listTools()).tools).toHaveLength(n);
        const r = await cliente.callTool({ name: "listar_profissionais", arguments: {} });
        expect(r.isError).toBeFalsy();
        await cliente.close();
      }
    } finally {
      servidor.closeAllConnections();
      await new Promise((r) => servidor.close(r));
    }
    await auditoria.descarregar();
    const linhas = (await readFile(join(dir, "auditoria.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(linhas.every((l) => l.porta === "mcp")).toBe(true);
    expect(linhas.map((l) => l.quem)).toEqual(expect.arrayContaining(["cred-n1", "cred-n2"]));
  });

  it("POST /api/v1/listar_profissionais com a chave → 200", async () => {
    const r = await request(montar())
      .post("/api/v1/listar_profissionais")
      .set("Authorization", `Bearer ${k1.chave}`)
      .send({});
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.dados.profissionais ?? r.body.dados).toBeDefined();
  });

  it("corpo JSON malformado SEM token → 401 (não 400)", async () => {
    const r = await request(montar())
      .post("/api/v1/listar_profissionais")
      .set("Content-Type", "application/json")
      .send("{ isto nao e json");
    expect(r.status).toBe(401);
  });

  it("Host fora da lista permitida → 403", async () => {
    const r = await request(montar()).get("/saude").set("Host", "malvado.example");
    expect(r.status).toBe(403);
  });

  it("o host público é aceito", async () => {
    const r = await request(montar()).get("/saude").set("Host", "agenda.exemplo.test");
    expect(r.status).toBe(200);
  });

  it("importar o módulo do servidor deixa TZ fixado, e fuso é o primeiro import", async () => {
    const original = process.env.TZ;
    try {
      delete process.env.TZ;
      vi.resetModules();
      await import("../src/servidor.js");
      expect(process.env.TZ).toBe("America/Sao_Paulo");
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
    const fonte = await readFile(new URL("../src/servidor.ts", import.meta.url), "utf8");
    expect(fonte.split("\n").find((l) => l.startsWith("import "))).toBe('import "./fuso.js"; // primeiro: fixa TZ antes de qualquer outro módulo');
  });

  it("deveEspelhar: só com espelho configurado E adaptador sessao", () => {
    const esp = { GOOGLE_CALENDAR_ID: "cal" };
    expect(deveEspelhar(config({ ...esp, ADAPTADOR: "sessao" }))).toBe(true);
    expect(deveEspelhar(config({ ...esp, ADAPTADOR: "falso" }))).toBe(false);
    expect(deveEspelhar(config({ ADAPTADOR: "sessao" }))).toBe(false);
  });

  describe("prepararCliente", () => {
    const esp = { GOOGLE_CALENDAR_ID: "cal", ADAPTADOR: "sessao" };

    it("credenciais ausentes: registra a linha fixa e segue sem espelho", () => {
      const linhas: string[] = [];
      const c = prepararCliente(config({ ...esp, PASTA_GOOGLE: join(dir, "nao-existe") }), undefined, (l) => linhas.push(l));
      expect(c).toBeNull();
      expect(linhas).toEqual(["espelho: desligado (credenciais do Google não encontradas)"]);
    });

    it("arquivo malformado: não lança, registra linha fixa sem texto do erro", async () => {
      await writeFile(join(dir, "google-oauth-client.json"), '{"installed": {"client_secret": "SEGREDO-123"');
      await writeFile(join(dir, "google-token.json"), "{}");
      const linhas: string[] = [];
      const c = prepararCliente(config({ ...esp, PASTA_GOOGLE: dir }), undefined, (l) => linhas.push(l));
      expect(c).toBeNull();
      expect(linhas).toEqual(["espelho: desligado (credenciais do Google ilegíveis)"]);
      expect(linhas.join("\n")).not.toContain("SEGREDO");
    });

    it("erro com texto da credencial no criador: a linha não o repete", () => {
      const linhas: string[] = [];
      const c = prepararCliente(
        config(esp),
        () => {
          throw new Error("Unexpected token SEGREDO-123");
        },
        (l) => linhas.push(l),
      );
      expect(c).toBeNull();
      expect(linhas.join("")).not.toContain("SEGREDO");
    });

    it("sem espelho configurado: nada a registrar", () => {
      const linhas: string[] = [];
      expect(prepararCliente(config({ ADAPTADOR: "sessao" }), undefined, (l) => linhas.push(l))).toBeNull();
      expect(linhas).toEqual([]);
    });

    it("ADAPTADOR=falso com espelho configurado: linha de desligado, sem tocar nos arquivos", () => {
      const linhas: string[] = [];
      const criar = vi.fn();
      expect(prepararCliente(config({ GOOGLE_CALENDAR_ID: "cal", ADAPTADOR: "falso" }), criar, (l) => linhas.push(l))).toBeNull();
      expect(criar).not.toHaveBeenCalled();
      expect(linhas).toEqual(["espelho: desligado (ADAPTADOR=falso)"]);
    });
  });
});

describe("enderecosEscuta", () => {
  it("escuta sempre em 127.0.0.1 e, com ESCUTA_EXTRA, também nele", () => {
    const base = { URL_PUBLICA: "https://agenda.exemplo.com" };
    expect(enderecosEscuta(carregarConfig(base))).toEqual(["127.0.0.1"]);
    expect(enderecosEscuta(carregarConfig({ ...base, ESCUTA_EXTRA: "172.18.0.1" }))).toEqual(["127.0.0.1", "172.18.0.1"]);
  });
});
