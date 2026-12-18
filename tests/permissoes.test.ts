import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { criarVerificador, gerarChave, lerCredenciais, type ArquivoCredenciais } from "../src/permissoes.js";

const EMISSOR = new URL("https://auth.exemplo.test/");
const AUD = "agenda-teste";
const oauth = { emissor: EMISSOR, audiencia: AUD, exigirEmailVerificado: true };

let privada: CryptoKey;
let outraPrivada: CryptoKey;
let conjunto: ReturnType<typeof createLocalJWKSet>;
const buscarChaves = () => conjunto;

async function jwt(claims: Record<string, unknown>, opc: { chave?: CryptoKey; aud?: string; exp?: string | number; alg?: string; iss?: string } = {}) {
  return new SignJWT({ email_verified: true, ...claims })
    .setProtectedHeader({ alg: opc.alg ?? "ES256", kid: "k1" })
    .setIssuer(opc.iss ?? EMISSOR.href)
    .setAudience(opc.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(opc.exp ?? "5m")
    .sign(opc.chave ?? privada);
}

const chave = gerarChave();
const arq: ArquivoCredenciais = {
  chaves: [
    { id: "tawany", sha256: chave.sha256, nivel: 1 },
    { id: "outra", sha256: createHash("sha256").update("agd_outra").digest("hex"), nivel: 2 },
  ],
  emails: { "Dono@Exemplo.com": 3 },
};

beforeAll(async () => {
  const par = await generateKeyPair("ES256");
  privada = par.privateKey;
  outraPrivada = (await generateKeyPair("ES256")).privateKey;
  const jwk = { ...(await exportJWK(par.publicKey)), kid: "k1", alg: "ES256", use: "sig" };
  conjunto = createLocalJWKSet({ keys: [jwk] });
});

describe("chaves de API", () => {
  const v = criarVerificador(arq, null);
  it("chave válida dá a identidade com o nível", async () => {
    expect(await v.verificar(chave.chave)).toEqual({ id: "tawany", nivel: 1, via: "chave" });
    expect(await v.verificar("agd_outra")).toEqual({ id: "outra", nivel: 2, via: "chave" });
  });
  it("chave errada ou vazia dá null", async () => {
    expect(await v.verificar("agd_errada")).toBeNull();
    expect(await v.verificar("agd_")).toBeNull();
    expect(await v.verificar("")).toBeNull();
  });
  it("gerarChave devolve chave com prefixo e sha256 conferindo", () => {
    const g = gerarChave();
    expect(g.chave).toMatch(/^agd_[A-Za-z0-9_-]{43}$/);
    expect(createHash("sha256").update(g.chave).digest("hex")).toBe(g.sha256);
  });
});

describe("OAuth (JWT)", () => {
  const v = criarVerificador(arq, oauth, buscarChaves);
  it("e-mail na lista (sem diferenciar maiúsculas) dá identidade oauth", async () => {
    const t = await jwt({ email: "DONO@exemplo.COM" });
    expect(await v.verificar(t)).toEqual({ id: "dono@exemplo.com", nivel: 3, via: "oauth" });
  });
  it("emissor sem barra final no iss é aceito (e com barra também)", async () => {
    const sem = criarVerificador(arq, { ...oauth, emissor: new URL("https://auth.exemplo.test") }, buscarChaves);
    const t = await jwt({ email: "dono@exemplo.com" }, { iss: "https://auth.exemplo.test" });
    expect(await sem.verificar(t)).toMatchObject({ nivel: 3 });
    expect(await sem.verificar(await jwt({ email: "dono@exemplo.com" }, { iss: "https://auth.exemplo.test/" }))).toMatchObject({ nivel: 3 });
  });
  it("emissor com caminho aceita o iss sem barra final", async () => {
    const com = criarVerificador(arq, { ...oauth, emissor: new URL("https://idp.exemplo.test/realms/x") }, buscarChaves);
    const t = await jwt({ email: "dono@exemplo.com" }, { iss: "https://idp.exemplo.test/realms/x" });
    expect(await com.verificar(t)).toMatchObject({ nivel: 3 });
  });
  it("sem a claim email_verified: null por padrão, identidade com a flag desligada", async () => {
    const t = await new SignJWT({ email: "dono@exemplo.com" })
      .setProtectedHeader({ alg: "ES256", kid: "k1" })
      .setIssuer(EMISSOR.href).setAudience(AUD).setExpirationTime("5m").sign(privada);
    expect(await v.verificar(t)).toBeNull();
    const frouxo = criarVerificador(arq, { ...oauth, exigirEmailVerificado: false }, buscarChaves);
    expect(await frouxo.verificar(t)).toMatchObject({ nivel: 3 });
    expect(await frouxo.verificar(await jwt({ email: "dono@exemplo.com", email_verified: false }))).toBeNull();
  });
  it("token que não tem forma de JWT não chama buscarChaves", async () => {
    let chamadas = 0;
    const espiao = criarVerificador(arq, oauth, () => { chamadas++; return conjunto; });
    const b = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    for (const t of ["lixo", "a.b", "a.b.c.d", "a.b.c", `${b({ alg: "HS256" })}.${b({})}.x`, `${b({ alg: "none" })}.${b({})}.`, `${b({})}.${b({})}.x`]) {
      expect(await espiao.verificar(t)).toBeNull();
    }
    expect(chamadas).toBe(0);
  });
  it("e-mail fora da lista dá null", async () => {
    expect(await v.verificar(await jwt({ email: "estranho@exemplo.com" }))).toBeNull();
  });
  it("sem e-mail dá null", async () => {
    expect(await v.verificar(await jwt({}))).toBeNull();
  });
  it("email_verified false dá null", async () => {
    expect(await v.verificar(await jwt({ email: "dono@exemplo.com", email_verified: false }))).toBeNull();
  });
  it("token vencido dá null", async () => {
    const t = await jwt({ email: "dono@exemplo.com" }, { exp: Math.floor(Date.now() / 1000) - 3600 });
    expect(await v.verificar(t)).toBeNull();
  });
  it("audiência ou emissor errados dão null", async () => {
    expect(await v.verificar(await jwt({ email: "dono@exemplo.com" }, { aud: "outra" }))).toBeNull();
    expect(await v.verificar(await jwt({ email: "dono@exemplo.com" }, { iss: "https://falso.test/" }))).toBeNull();
  });
  it("assinatura de outra chave dá null", async () => {
    expect(await v.verificar(await jwt({ email: "dono@exemplo.com" }, { chave: outraPrivada }))).toBeNull();
  });
  it("algoritmo simétrico (HS256) é recusado", async () => {
    const t = await new SignJWT({ email: "dono@exemplo.com" })
      .setProtectedHeader({ alg: "HS256", kid: "k1" })
      .setIssuer(EMISSOR.href).setAudience(AUD).setExpirationTime("5m")
      .sign(new TextEncoder().encode("segredo-de-teste-com-32-bytes-ou-mais!!"));
    expect(await v.verificar(t)).toBeNull();
  });
  it("token alg none dá null", async () => {
    const b = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const t = `${b({ alg: "none" })}.${b({ email: "dono@exemplo.com", iss: EMISSOR.href, aud: AUD })}.`;
    expect(await v.verificar(t)).toBeNull();
  });
  it("lixo que não é JWT dá null sem lançar", async () => {
    expect(await v.verificar("não-é-token")).toBeNull();
  });
  it("falha ao buscar chaves dá null", async () => {
    const quebrado = criarVerificador(arq, oauth, () => { throw new Error("rede"); });
    expect(await quebrado.verificar(await jwt({ email: "dono@exemplo.com" }))).toBeNull();
  });
  it("oauth null recusa JWT", async () => {
    const sem = criarVerificador(arq, null, buscarChaves);
    expect(await sem.verificar(await jwt({ email: "dono@exemplo.com" }))).toBeNull();
  });
});

describe("lerCredenciais", () => {
  const pasta = mkdtempSync(join(tmpdir(), "cred-"));
  const escrever = (nome: string, conteudo: unknown) => {
    const p = join(pasta, nome);
    writeFileSync(p, typeof conteudo === "string" ? conteudo : JSON.stringify(conteudo));
    return p;
  };
  it("lê arquivo válido", () => {
    const p = escrever("ok.json", arq);
    expect(lerCredenciais(p)).toEqual(arq);
  });
  it("nível inválido, sha256 ruim, JSON quebrado e arquivo ausente lançam citando o caminho, sem o hash", () => {
    const segredo = "ab".repeat(31); // 62 hex: inválido
    const casos = [
      escrever("n.json", { chaves: [{ id: "a", sha256: chave.sha256, nivel: 4 }], emails: {} }),
      escrever("h.json", { chaves: [{ id: "a", sha256: segredo, nivel: 1 }], emails: {} }),
      escrever("e.json", { chaves: [], emails: { "a@b.c": 0 } }),
      escrever("q.json", "{ quebrado"),
      join(pasta, "ausente.json"),
    ];
    for (const p of casos) {
      let msg = "";
      try { lerCredenciais(p); } catch (e) { msg = (e as Error).message; }
      expect(msg).toContain(p);
      expect(msg).not.toContain(segredo);
      expect(msg).not.toContain(chave.sha256);
    }
  });
});
