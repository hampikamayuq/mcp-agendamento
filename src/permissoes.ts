import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import * as z from "zod/v4";
import type { Config } from "./config.js";
import type { Nivel } from "./operacoes.js";

export interface Identidade {
  id: string;
  nivel: Nivel;
  via: "chave" | "oauth";
}

export interface Verificador {
  verificar(tokenPortador: string): Promise<Identidade | null>;
}

export interface ArquivoCredenciais {
  chaves: { id: string; sha256: string; nivel: Nivel }[];
  emails: Record<string, Nivel>;
}

/** Chaves para verificar o JWT (o que o segundo argumento de jwtVerify aceita). */
export type ChavesJwt = Parameters<typeof jwtVerify>[1];
export type BuscarChaves = () => ChavesJwt | Promise<ChavesJwt>;

const PREFIXO_CHAVE = "agd_";
const ALGORITMOS = ["RS256", "ES256", "PS256", "EdDSA"];

const esquemaNivel = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const esquemaArquivo = z.object({
  chaves: z.array(
    z.object({
      id: z.string().min(1),
      sha256: z.string().regex(/^[0-9a-fA-F]{64}$/),
      nivel: esquemaNivel,
    }),
  ),
  emails: z.record(z.string(), esquemaNivel),
});

/** Lê e valida credenciais.json. Os erros citam o arquivo, nunca o conteúdo. */
export function lerCredenciais(caminho: string): ArquivoCredenciais {
  let bruto: unknown;
  try {
    bruto = JSON.parse(readFileSync(caminho, "utf8"));
  } catch {
    throw new Error(`Não foi possível ler o arquivo de credenciais ${caminho}.`);
  }
  const r = esquemaArquivo.safeParse(bruto);
  if (!r.success) {
    throw new Error(`Arquivo de credenciais ${caminho} inválido: formato inesperado.`);
  }
  return r.data;
}

export function gerarChave(): { chave: string; sha256: string } {
  const chave = PREFIXO_CHAVE + randomBytes(32).toString("base64url");
  return { chave, sha256: sha256Hex(chave) };
}

function sha256Hex(texto: string): string {
  return createHash("sha256").update(texto).digest("hex");
}

function decodificarJson(segmento: string): unknown {
  try {
    return JSON.parse(Buffer.from(segmento, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

/** Três segmentos base64url e cabeçalho JSON com `alg` permitido. */
function pareceJwt(token: string): boolean {
  const partes = token.split(".");
  if (partes.length !== 3) return false;
  if (!partes.every((p, i) => (i === 2 && p === "") || /^[A-Za-z0-9_-]+$/.test(p))) return false;
  const cab = decodificarJson(partes[0]!) as { alg?: unknown } | null;
  return typeof cab?.alg === "string" && ALGORITMOS.includes(cab.alg);
}

/** Busca o jwks_uri nos metadados do emissor e monta o conjunto remoto (cache após o 1º sucesso). */
function buscarChavesDoEmissor(emissor: URL): BuscarChaves {
  let cache: JWTVerifyGetKey | null = null;
  const base = emissor.href.replace(/\/+$/, "");
  return async () => {
    if (cache) return cache;
    // RFC 8414 insere o caminho bem-conhecido entre o host e o caminho do emissor; OIDC acrescenta ao fim.
    const alvos = [
      emissor.origin + "/.well-known/oauth-authorization-server" + emissor.pathname.replace(/\/+$/, ""),
      base + "/.well-known/oauth-authorization-server",
      base + "/.well-known/openid-configuration",
    ].filter((u, i, todos) => todos.indexOf(u) === i);
    for (const alvo of alvos) {
      try {
        const resp = await fetch(alvo, { signal: AbortSignal.timeout(5000) });
        if (!resp.ok) continue;
        const meta = (await resp.json()) as { jwks_uri?: unknown };
        if (typeof meta.jwks_uri !== "string") continue;
        cache = createRemoteJWKSet(new URL(meta.jwks_uri));
        return cache;
      } catch {
        continue;
      }
    }
    throw new Error("Chaves do emissor indisponíveis.");
  };
}

export function criarVerificador(
  arq: ArquivoCredenciais,
  oauth: Config["oauth"],
  buscarChaves?: BuscarChaves,
): Verificador {
  const chaves = arq.chaves.map((c) => ({
    id: c.id,
    nivel: c.nivel,
    digest: Buffer.from(c.sha256, "hex"),
  }));
  const emails = new Map(Object.entries(arq.emails).map(([e, n]) => [e.trim().toLowerCase(), n]));
  const obterChaves = oauth ? (buscarChaves ?? buscarChavesDoEmissor(oauth.emissor)) : null;

  function porChave(token: string): Identidade | null {
    const digest = createHash("sha256").update(token).digest();
    let achada: Identidade | null = null;
    for (const c of chaves) {
      // Sem saída antecipada: todas as chaves são comparadas.
      if (timingSafeEqual(digest, c.digest) && !achada) {
        achada = { id: c.id, nivel: c.nivel, via: "chave" };
      }
    }
    return achada;
  }

  async function porJwt(token: string): Promise<Identidade | null> {
    if (!oauth || !obterChaves || !pareceJwt(token)) return null;
    const href = oauth.emissor.href;
    const { payload } = await jwtVerify(token, (await obterChaves()) as JWTVerifyGetKey, {
      issuer: [href, href.replace(/\/$/, "")],
      audience: oauth.audiencia,
      algorithms: ALGORITMOS,
    });
    if (typeof payload.email !== "string") return null;
    if (oauth.exigirEmailVerificado ? payload.email_verified !== true : payload.email_verified === false) return null;
    const email = payload.email.trim().toLowerCase();
    const nivel = emails.get(email);
    return nivel ? { id: email, nivel, via: "oauth" } : null;
  }

  return {
    async verificar(token) {
      try {
        if (typeof token !== "string" || token === "") return null;
        if (token.startsWith(PREFIXO_CHAVE)) return porChave(token);
        return await porJwt(token);
      } catch {
        return null;
      }
    },
  };
}
