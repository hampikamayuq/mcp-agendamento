export interface Config {
  porta: number; // PORTA, padrão 8787
  escutaExtra: string | null; // ESCUTA_EXTRA: IPv4 de rede privada onde também escutar (ex. o gateway da rede Docker do proxy); padrão só 127.0.0.1
  urlPublica: URL; // URL_PUBLICA, ex. https://agenda.dermatocopacabana.com.br
  adaptador: "sessao" | "falso"; // ADAPTADOR, padrão "sessao"
  escrita: boolean; // ESCRITA: "true" liga marcar/remarcar/cancelar (nível 3); padrão desligada
  pastaPerfil: string; // PASTA_PERFIL, padrão ./perfil
  arquivoCredenciais: string; // ARQUIVO_CREDENCIAIS, padrão ./credenciais.json
  arquivoAuditoria: string; // ARQUIVO_AUDITORIA, padrão ./auditoria.jsonl
  oauth: { emissor: URL; audiencia: string; exigirEmailVerificado: boolean } | null; // OAUTH_EMISSOR + OAUTH_AUDIENCIA; null se ausentes; OAUTH_EXIGIR_EMAIL_VERIFICADO (padrão true)
  espelho: {
    calendarioId: string;
    dias: number;
    cores: Record<string, string>; // CORES_JSON: sobrenome (minúsculo) → colorId; padrão CORES_PADRAO
    statusCancelada: number[]; // STATUS_CANCELADA, separados por vírgula; padrão vazio
    pastaCredenciais: string; // PASTA_GOOGLE, padrão "."
  } | null; // GOOGLE_CALENDAR_ID, DIAS (padrão 30)
  aviso: { usuario: string; senhaApp: string; para: string[] } | null; // GMAIL_USUARIO, GMAIL_SENHA_APP, AVISO_PARA
}

/** Cor por profissional (paleta do Google Calendar), pelo sobrenome em minúsculas. Igual ao legado. */
export const CORES_PADRAO: Record<string, string> = {
  ceccarelli: "9",
  galvez: "10",
  gálvez: "10",
  stohmann: "3",
  cabral: "6",
  andrade: "7",
  regina: "5",
};

function cores(env: NodeJS.ProcessEnv): Record<string, string> {
  const valor = env.CORES_JSON?.trim();
  if (!valor) return CORES_PADRAO;
  let obj: unknown;
  try {
    obj = JSON.parse(valor);
  } catch {
    throw new Error("Variável CORES_JSON não é um JSON válido.");
  }
  if (
    typeof obj !== "object" ||
    obj === null ||
    Array.isArray(obj) ||
    !Object.values(obj).every((v) => typeof v === "string")
  ) {
    throw new Error("Variável CORES_JSON deve ser um objeto com valores em texto.");
  }
  // A busca põe só o nome da agenda em minúsculas; as chaves precisam estar iguais.
  return Object.fromEntries(Object.entries(obj as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
}

function statusCancelada(env: NodeJS.ProcessEnv): number[] {
  const valor = env.STATUS_CANCELADA?.trim();
  if (!valor) return [];
  return valor
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const n = Number(s);
      if (!Number.isInteger(n)) throw new Error("Variável STATUS_CANCELADA deve ser uma lista de inteiros separados por vírgula.");
      return n;
    });
}

function url(env: NodeJS.ProcessEnv, nome: string): URL {
  const valor = env[nome]?.trim();
  if (!valor) throw new Error(`Variável ${nome} é obrigatória.`);
  try {
    return new URL(valor);
  } catch {
    throw new Error(`Variável ${nome} não é uma URL válida.`);
  }
}

function inteiroPositivo(env: NodeJS.ProcessEnv, nome: string, padrao: number): number {
  const valor = env[nome]?.trim();
  if (!valor) return padrao;
  const n = Number(valor);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Variável ${nome} deve ser um inteiro positivo.`);
  }
  return n;
}

/** Só IPv4 de rede privada (10/8, 172.16/12, 192.168/16): nunca 0.0.0.0 nem endereço público. */
function escutaExtra(env: NodeJS.ProcessEnv): string | null {
  const valor = env.ESCUTA_EXTRA?.trim();
  if (!valor) return null;
  const partes = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(valor)?.slice(1).map(Number);
  const privado =
    partes !== undefined &&
    partes.every((n) => n <= 255) &&
    (partes[0] === 10 ||
      (partes[0] === 172 && partes[1]! >= 16 && partes[1]! <= 31) ||
      (partes[0] === 192 && partes[1] === 168));
  if (!privado) {
    throw new Error("Variável ESCUTA_EXTRA deve ser um IPv4 de rede privada (10.x, 172.16–31.x ou 192.168.x).");
  }
  return valor;
}

function grupo(env: NodeJS.ProcessEnv, nomes: string[]): Record<string, string> | null {
  const presentes = nomes.filter((n) => env[n]?.trim());
  if (presentes.length === 0) return null;
  const faltando = nomes.filter((n) => !env[n]?.trim());
  if (faltando.length > 0) {
    throw new Error(`Configuração incompleta: falta ${faltando.join(", ")}.`);
  }
  return Object.fromEntries(nomes.map((n) => [n, env[n]!.trim()]));
}

export function carregarConfig(env: NodeJS.ProcessEnv): Config {
  const urlPublica = url(env, "URL_PUBLICA");

  const adaptador = env.ADAPTADOR?.trim() || "sessao";
  if (adaptador !== "sessao" && adaptador !== "falso") {
    throw new Error('Variável ADAPTADOR deve ser "sessao" ou "falso".');
  }

  const escrita = env.ESCRITA?.trim();
  if (escrita && escrita !== "true" && escrita !== "false") {
    throw new Error('Variável ESCRITA deve ser "true" ou "false".');
  }

  const g = grupo(env, ["OAUTH_EMISSOR", "OAUTH_AUDIENCIA"]);
  const exigir = env.OAUTH_EXIGIR_EMAIL_VERIFICADO?.trim();
  if (exigir && exigir !== "true" && exigir !== "false") {
    throw new Error('Variável OAUTH_EXIGIR_EMAIL_VERIFICADO deve ser "true" ou "false".');
  }
  const oauth = g
    ? {
        emissor: url(env, "OAUTH_EMISSOR"),
        audiencia: g.OAUTH_AUDIENCIA!,
        exigirEmailVerificado: exigir !== "false",
      }
    : null;

  const calendarioId = env.GOOGLE_CALENDAR_ID?.trim();
  const espelho = calendarioId
    ? {
        calendarioId,
        dias: inteiroPositivo(env, "DIAS", 30),
        cores: cores(env),
        statusCancelada: statusCancelada(env),
        pastaCredenciais: env.PASTA_GOOGLE?.trim() || ".",
      }
    : null;

  const a = grupo(env, ["GMAIL_USUARIO", "GMAIL_SENHA_APP", "AVISO_PARA"]);
  const aviso = a
    ? {
        usuario: a.GMAIL_USUARIO!,
        senhaApp: a.GMAIL_SENHA_APP!,
        para: a.AVISO_PARA!.split(",").map((s) => s.trim()).filter(Boolean),
      }
    : null;

  return {
    porta: inteiroPositivo(env, "PORTA", 8787),
    escutaExtra: escutaExtra(env),
    urlPublica,
    adaptador,
    escrita: escrita === "true",
    pastaPerfil: env.PASTA_PERFIL?.trim() || "./perfil",
    arquivoCredenciais: env.ARQUIVO_CREDENCIAIS?.trim() || "./credenciais.json",
    arquivoAuditoria: env.ARQUIVO_AUDITORIA?.trim() || "./auditoria.jsonl",
    oauth,
    espelho,
    aviso,
  };
}
