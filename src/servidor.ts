import "./fuso.js"; // primeiro: fixa TZ antes de qualquer outro módulo
import { pathToFileURL } from "node:url";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { buildOAuthProtectedResourceMetadata, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/server";
import type { AuthInfo, OAuthMetadata } from "@modelcontextprotocol/server";
import { hostHeaderValidation } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import express, { type NextFunction, type Request, type Response } from "express";
import type { Server } from "node:http";
import { comProtecao } from "./agenda/protecao.js";
import { criarAgendaFalsa } from "./agenda/falso.js";
import { criarAgendaSessao } from "./agenda/sessao/adaptador.js";
import { abrirNavegador, type Navegador } from "./agenda/sessao/navegador.js";
import type { Agenda } from "./agenda/tipos.js";
import { criarAuditoria, type Auditoria } from "./auditoria.js";
import { comAviso, criarAvisador } from "./avisos.js";
import { carregarConfig, type Config } from "./config.js";
import { configurarEscrita } from "./escrita.js";
import { agendarEspelho } from "./espelho/agendar.js";
import { criarClienteGoogle, espelhar } from "./espelho/google.js";
import { criarVerificador, lerCredenciais, type Identidade, type Verificador } from "./permissoes.js";
import { criarRotasHttp } from "./portas/http.js";
import { criarFabricaMcp } from "./portas/mcp.js";

export interface DependenciasApp {
  verificador?: Verificador;
  auditoria?: Auditoria;
}

type ComAuth = Request & { auth?: AuthInfo };

const INTERVALO_ESPELHO_MS = 15 * 60 * 1000;

/**
 * `agenda` já vem embrulhada (comAviso(comProtecao(...))). O app não escuta: quem chama decide.
 * Sem log de requisição: URLs com consulta, corpos e Authorization nunca são registrados.
 */
export function criarApp(config: Config, agenda: Agenda, deps: DependenciasApp = {}): express.Express {
  const auditoria = deps.auditoria ?? criarAuditoria(config.arquivoAuditoria);
  const verificador = deps.verificador ?? criarVerificador(lerCredenciais(config.arquivoCredenciais), config.oauth);

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");

  // Proteção contra DNS rebinding: o proxy repassa o Host público.
  app.use(hostHeaderValidation([config.urlPublica.hostname, "127.0.0.1", "localhost"]));

  // Antes de qualquer analisador global (não há nenhum): o roteador HTTP lê o próprio JSON,
  // depois de autenticar, então corpo malformado sem token dá 401, não 400.
  app.use(criarRotasHttp({ agenda, auditoria, verificador }));

  const urlMcp = new URL("/mcp", config.urlPublica);
  const urlMetadados = config.oauth ? getOAuthProtectedResourceMetadataUrl(urlMcp) : null;

  if (config.oauth && urlMetadados) {
    // RFC 9728. Só o documento de recurso protegido: o do servidor de autorização fica no emissor.
    const metadados = buildOAuthProtectedResourceMetadata({
      oauthMetadata: { issuer: config.oauth.emissor.href.replace(/\/$/, "") } as OAuthMetadata,
      resourceServerUrl: urlMcp,
    });
    app.get(new URL(urlMetadados).pathname, (_req, res) => {
      res.json(metadados);
    });
  }

  async function autenticar(req: ComAuth, res: Response, next: NextFunction): Promise<void> {
    const m = /^Bearer[ \t]+(.+)$/i.exec(req.get("authorization") ?? "");
    const token = m?.[1]?.trim() ?? "";
    let identidade: Identidade | null = null;
    if (token !== "") {
      try {
        identidade = await verificador.verificar(token);
      } catch {
        identidade = null;
      }
    }
    if (!identidade) {
      res.setHeader("WWW-Authenticate", urlMetadados ? `Bearer resource_metadata="${urlMetadados}"` : "Bearer");
      res.status(401).json({ error: "invalid_token", error_description: "Credencial ausente ou inválida." });
      return;
    }
    req.auth = { token, clientId: identidade.id, scopes: [], extra: { identidade } };
    next();
  }

  const fabrica = criarFabricaMcp({ agenda, auditoria });
  const manipulador = createMcpHandler(
    (ctx) => {
      const identidade = ctx.authInfo?.extra?.identidade as Identidade | undefined;
      if (!identidade) throw new Error("identidade ausente");
      return fabrica(identidade);
    },
    { onerror: (e) => console.error(`[mcp] ${e.name}`) },
  );
  const aoNode = toNodeHandler(manipulador, {
    onerror: (e) => console.error(`[mcp] ${e.name}`),
    maxRequestBodySize: 1024 * 1024,
  });

  const mcp = (req: Request, res: Response): void => {
    res.setHeader("Cache-Control", "no-store");
    void aoNode(req as never, res as never);
  };
  app.post("/mcp", autenticar, mcp);
  app.get("/mcp", autenticar, mcp);
  app.delete("/mcp", autenticar, mcp);

  return app;
}

/** O espelho apaga eventos reais do Google: nunca roda com o adaptador falso. */
/** Sempre 127.0.0.1 (o relogin e os testes locais usam); ESCUTA_EXTRA deixa o proxy em contêiner alcançar o servidor. */
export function enderecosEscuta(config: Config): string[] {
  return config.escutaExtra ? ["127.0.0.1", config.escutaExtra] : ["127.0.0.1"];
}

export function deveEspelhar(config: Config): boolean {
  return config.espelho !== null && config.adaptador === "sessao";
}

type Cliente = ReturnType<typeof criarClienteGoogle>;

/**
 * Cliente do Google para o espelho, ou null (servidor segue sem espelho). Nunca lança e nunca registra o texto do erro:
 * arquivo malformado pode citar pedaços da credencial.
 */
export function prepararCliente(
  config: Config,
  criar: (pasta: string) => Cliente = criarClienteGoogle,
  log: (linha: string) => void = (l) => console.log(l),
): Cliente {
  if (!config.espelho) return null;
  if (!deveEspelhar(config)) {
    log("espelho: desligado (ADAPTADOR=falso)");
    return null;
  }
  try {
    const cliente = criar(config.espelho.pastaCredenciais);
    if (!cliente) log("espelho: desligado (credenciais do Google não encontradas)");
    return cliente;
  } catch {
    log("espelho: desligado (credenciais do Google ilegíveis)");
    return null;
  }
}

/** Processo: compõe a agenda de produção, sobe o Express e o espelho. */
export async function iniciar(env: NodeJS.ProcessEnv = process.env): Promise<{ parar(): Promise<void> }> {
  const config = carregarConfig(env);
  const auditoria = criarAuditoria(config.arquivoAuditoria);
  const avisador = criarAvisador(config.aviso);

  const cliente = prepararCliente(config); // antes do Chrome: falha aqui não deve custar um relançamento

  let navegador: Navegador | null = null;
  let agenda: Agenda;
  if (config.adaptador === "falso") {
    console.warn("[servidor] ATENÇÃO: ADAPTADOR=falso — dados fictícios, sem Doctoralia. Não use em produção.");
    agenda = criarAgendaFalsa();
  } else {
    navegador = abrirNavegador(config.pastaPerfil);
    agenda = comAviso(comProtecao(criarAgendaSessao(navegador)), avisador);
  }

  let espelho: { parar(): Promise<void>; rodarAgora(): void } | null = null;
  // Depois de gravar, o espelho do Google roda de novo em 5 s (tempo de o Doctoralia assentar a mudança).
  configurarEscrita({ ligada: config.escrita, aoGravar: () => void setTimeout(() => espelho?.rodarAgora(), 5000).unref() });
  console.log(`[servidor] escrita: ${config.escrita ? "LIGADA (marcar, remarcar e cancelar para nível 3)" : "desligada"}`);

  const app = criarApp(config, agenda, { auditoria });
  const servidores: Server[] = [];
  for (const endereco of enderecosEscuta(config)) {
    servidores.push(
      await new Promise<Server>((resolve, reject) => {
        const s = app.listen(config.porta, endereco, () => resolve(s));
        s.once("error", reject);
      }),
    );
    console.log(`[servidor] escutando em ${endereco}:${config.porta}`);
  }

  // Aquecimento: não fatal.
  void agenda
    .listarProfissionais()
    .then(() => console.log("aquecimento: ok"))
    .catch((e: unknown) => console.log(`aquecimento: falhou ${codigoOuNome(e)}`));

  if (config.espelho && cliente) {
    const cfg = config.espelho;
    espelho = agendarEspelho(async () => {
      try {
        const r = await espelhar(agenda, cliente, cfg);
        console.log(`espelho: criar ${r.criar}, atualizar ${r.atualizar}, apagar ${r.apagar}`);
      } catch (e) {
        // Nunca a mensagem: pode citar dado do evento.
        console.log(`espelho: falhou ${codigoOuNome(e)}`);
      }
    }, INTERVALO_ESPELHO_MS);
  }

  let encerrando: Promise<void> | null = null;
  const parar = (): Promise<void> =>
    (encerrando ??= (async () => {
      const espera = espelho?.parar();
      await Promise.all(
        servidores.map(
          (servidor) =>
            new Promise<void>((r) => {
              servidor.close(() => r());
              servidor.closeAllConnections();
            }),
        ),
      );
      await espera;
      await auditoria.descarregar();
      await navegador?.fechar();
    })());
  return { parar };
}

function codigoOuNome(e: unknown): string {
  const codigo = (e as { codigo?: unknown } | null)?.codigo;
  if (typeof codigo === "string") return codigo;
  return e instanceof Error ? e.name : "Error";
}

const executadoComoProcesso = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (executadoComoProcesso) {
  iniciar().then(
    (s) => {
      const encerrar = () => void s.parar().then(() => process.exit(0), () => process.exit(1));
      process.on("SIGTERM", encerrar);
      process.on("SIGINT", encerrar);
    },
    (e: unknown) => {
      console.error(`[servidor] falha ao iniciar: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
}
