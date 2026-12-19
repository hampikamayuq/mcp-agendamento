import express, { type NextFunction, type Request, type Response } from "express";
import * as z from "zod/v4";
import { ErroAgenda, type Agenda, type CodigoErro } from "../agenda/tipos.js";
import type { Auditoria } from "../auditoria.js";
import { OPERACOES, executarOperacao, operacoesPara } from "../operacoes.js";
import type { Identidade, Verificador } from "../permissoes.js";

export interface DependenciasHttp {
  agenda: Agenda;
  auditoria: Auditoria;
  verificador: Verificador;
}

const STATUS: Record<CodigoErro, number> = {
  ENTRADA_INVALIDA: 400,
  SEM_PERMISSAO: 403,
  NAO_ENCONTRADO: 404,
  SESSAO_EXPIRADA: 503,
  DOCTORALIA_FORA: 503,
  HORARIO_OCUPADO: 409,
  CODIGO_EXPIRADO: 410,
};

function falha(res: Response, codigo: CodigoErro, mensagem: string, status = STATUS[codigo]): void {
  res.status(status).json({ ok: false, erro: { codigo, mensagem } });
}

function agendaIdDe(corpo: unknown): number | undefined {
  if (typeof corpo !== "object" || corpo === null) return undefined;
  const v = (corpo as Record<string, unknown>).agenda_id;
  return typeof v === "number" ? v : undefined;
}

type ComIdentidade = Request & { identidade?: Identidade };

export function criarRotasHttp(dep: DependenciasHttp): express.Router {
  const rota = express.Router();

  function auditar(
    identidade: Identidade,
    operacao: string,
    resultado: "ok" | CodigoErro,
    inicio: number,
    agendaId?: number,
  ): void {
    try {
      dep.auditoria.registrar({
        quem: identidade.id,
        porta: "http",
        operacao,
        resultado,
        ms: Date.now() - inicio,
        ...(agendaId !== undefined ? { agendaId } : {}),
      });
    } catch {
      console.error("[http] falha ao auditar");
    }
  }

  rota.get("/saude", (_req, res) => {
    res.json({ ok: true });
  });

  // Dados de paciente: nunca ficam em cache.
  rota.use("/api/v1", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  // Autenticação (antes de ler o corpo).
  rota.use("/api/v1", async (req: ComIdentidade, res, next) => {
    const m = /^Bearer[ \t]+(.+)$/i.exec(req.get("authorization") ?? "");
    const token = m?.[1]?.trim() ?? "";
    let identidade: Identidade | null = null;
    if (token !== "") {
      try {
        identidade = await dep.verificador.verificar(token);
      } catch {
        identidade = null;
      }
    }
    if (!identidade) {
      res.setHeader("WWW-Authenticate", "Bearer");
      falha(res, "SEM_PERMISSAO", "Credencial ausente ou inválida.", 401);
      return;
    }
    req.identidade = identidade;
    next();
  });

  rota.use("/api/v1", express.json({ limit: "100kb" }));

  rota.get("/api/v1/operacoes", (req: ComIdentidade, res) => {
    const identidade = req.identidade!;
    const inicio = Date.now();
    const operacoes = operacoesPara(identidade.nivel).map((o) => ({
      nome: o.nome,
      descricao: o.descricao,
      entrada: z.toJSONSchema(o.entrada),
    }));
    res.json({ ok: true, dados: { operacoes } });
    auditar(identidade, "operacoes", "ok", inicio);
  });

  rota.post("/api/v1/:operacao", async (req: ComIdentidade, res) => {
    const identidade = req.identidade!;
    const inicio = Date.now();
    const nome = String(req.params.operacao);
    // Nome desconhecido não vai para a auditoria (vem da URL, pode conter qualquer coisa).
    const operacaoAuditada = OPERACOES.some((o) => o.nome === nome) ? nome : "desconhecida";
    const agendaId = agendaIdDe(req.body);
    let resultado: "ok" | CodigoErro = "ok";
    try {
      const dados = await executarOperacao(nome, identidade.nivel, req.body, dep.agenda, new Date(), identidade.id);
      res.json({ ok: true, dados });
    } catch (e) {
      if (e instanceof ErroAgenda) {
        resultado = e.codigo;
        falha(res, e.codigo, e.message);
      } else {
        resultado = "DOCTORALIA_FORA";
        // Só o nome do erro: mensagem, entrada e pilha podem carregar dado de paciente.
        console.error(`[http] ${operacaoAuditada} ${e instanceof Error ? e.name : "Error"}`);
        falha(res, "DOCTORALIA_FORA", "erro inesperado");
      }
    } finally {
      auditar(identidade, operacaoAuditada, resultado, inicio, agendaId);
    }
  });

  // Corpo ilegível (JSON malformado, grande demais): mensagem fixa, sem eco do conteúdo.
  rota.use("/api/v1", (erro: unknown, req: ComIdentidade, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(erro);
    if (req.identidade) {
      const nome = String(req.path.split("/")[1] ?? "");
      const op = OPERACOES.some((o) => o.nome === nome) ? nome : "desconhecida";
      auditar(req.identidade, op, "ENTRADA_INVALIDA", Date.now());
    }
    falha(res, "ENTRADA_INVALIDA", "O corpo da requisição não é um JSON válido.");
  });

  return rota;
}
