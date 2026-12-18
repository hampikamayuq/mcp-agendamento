export interface Config {
  porta: number; // PORTA, padrão 8787
  urlPublica: URL; // URL_PUBLICA, ex. https://agenda.dermatocopacabana.com.br
  adaptador: "sessao" | "falso"; // ADAPTADOR, padrão "sessao"
  pastaPerfil: string; // PASTA_PERFIL, padrão ./perfil
  arquivoCredenciais: string; // ARQUIVO_CREDENCIAIS, padrão ./credenciais.json
  arquivoAuditoria: string; // ARQUIVO_AUDITORIA, padrão ./auditoria.jsonl
  oauth: { emissor: URL; audiencia: string; exigirEmailVerificado: boolean } | null; // OAUTH_EMISSOR + OAUTH_AUDIENCIA; null se ausentes; OAUTH_EXIGIR_EMAIL_VERIFICADO (padrão true)
  espelho: { calendarioId: string; dias: number } | null; // GOOGLE_CALENDAR_ID, DIAS (padrão 30)
  aviso: { usuario: string; senhaApp: string; para: string[] } | null; // GMAIL_USUARIO, GMAIL_SENHA_APP, AVISO_PARA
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
    ? { calendarioId, dias: inteiroPositivo(env, "DIAS", 30) }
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
    urlPublica,
    adaptador,
    pastaPerfil: env.PASTA_PERFIL?.trim() || "./perfil",
    arquivoCredenciais: env.ARQUIVO_CREDENCIAIS?.trim() || "./credenciais.json",
    arquivoAuditoria: env.ARQUIVO_AUDITORIA?.trim() || "./auditoria.jsonl",
    oauth,
    espelho,
    aviso,
  };
}
