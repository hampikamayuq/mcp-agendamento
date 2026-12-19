import { McpServer } from "@modelcontextprotocol/server";
import { ErroAgenda, type Agenda, type CodigoErro } from "../agenda/tipos.js";
import type { Auditoria } from "../auditoria.js";
import { executarOperacao, operacoesPara } from "../operacoes.js";
import type { Identidade } from "../permissoes.js";

export interface DependenciasMcp {
  agenda: Agenda;
  auditoria: Auditoria;
}

function agendaIdDe(args: unknown): number | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const v = (args as Record<string, unknown>).agenda_id;
  return typeof v === "number" ? v : undefined;
}

/** Um McpServer novo por pedido (sem estado), com as ferramentas permitidas ao nível da identidade. */
export function criarFabricaMcp(dep: DependenciasMcp): (identidade: Identidade) => McpServer {
  return (identidade) => {
    const servidor = new McpServer({ name: "agenda-doctoralia", version: "1.0.0" });

    for (const op of operacoesPara(identidade.nivel)) {
      servidor.registerTool(
        op.nome,
        {
          description: op.descricao,
          inputSchema: op.entrada,
          annotations: { readOnlyHint: !op.escrita },
        },
        async (args: unknown) => {
          const inicio = Date.now();
          const agendaId = agendaIdDe(args);
          let resultado: "ok" | CodigoErro = "ok";
          try {
            const r = await executarOperacao(op.nome, identidade.nivel, args, dep.agenda, new Date(), identidade.id);
            return {
              content: [{ type: "text" as const, text: JSON.stringify(r) }],
              structuredContent: r as Record<string, unknown>,
            };
          } catch (e) {
            let texto: string;
            if (e instanceof ErroAgenda) {
              resultado = e.codigo;
              texto = `${e.codigo}: ${e.message}`;
            } else {
              resultado = "DOCTORALIA_FORA";
              texto = "DOCTORALIA_FORA: erro inesperado";
              // Só o nome do erro: mensagem, entrada e pilha podem carregar dado de paciente.
              console.error(`[mcp] ${op.nome} ${e instanceof Error ? e.name : "Error"}`);
            }
            return { isError: true, content: [{ type: "text" as const, text: texto }] };
          } finally {
            try {
              dep.auditoria.registrar({
                quem: identidade.id,
                porta: "mcp",
                operacao: op.nome,
                resultado,
                ms: Date.now() - inicio,
                ...(agendaId !== undefined ? { agendaId } : {}),
              });
            } catch {
              console.error("[mcp] falha ao auditar");
            }
          }
        },
      );
    }
    return servidor;
  };
}
