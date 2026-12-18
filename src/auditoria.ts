import { appendFile } from "node:fs/promises";
import type { CodigoErro } from "./agenda/tipos.js";

export interface RegistroAuditoria {
  quem: string;
  porta: "mcp" | "http";
  operacao: string;
  resultado: "ok" | CodigoErro;
  ms: number;
  agendaId?: number;
}

/**
 * Registro append-only, uma linha JSON por chamada. Só as chaves da lista
 * permitida são gravadas (montadas campo a campo), então nenhum dado de
 * entrada (nome, telefone, termo de busca) chega ao arquivo.
 */
export function criarAuditoria(arquivo: string) {
  let fila: Promise<void> = Promise.resolve();

  return {
    registrar(r: RegistroAuditoria): void {
      try {
        const linha: Record<string, unknown> = {
          quando: new Date().toISOString(),
          quem: r.quem,
          porta: r.porta,
          operacao: r.operacao,
          resultado: r.resultado,
          ms: r.ms,
        };
        if (r.agendaId !== undefined) linha.agendaId = r.agendaId;
        const texto = JSON.stringify(linha) + "\n";
        fila = fila
          .then(() => appendFile(arquivo, texto))
          .catch(() => {
            console.error("[auditoria] falha ao gravar");
          });
      } catch {
        console.error("[auditoria] falha ao gravar");
      }
    },
    /** Resolve quando tudo que foi registrado até aqui já está no disco. */
    descarregar(): Promise<void> {
      return fila;
    },
  };
}

export type Auditoria = ReturnType<typeof criarAuditoria>;
