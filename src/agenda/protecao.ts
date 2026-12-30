import type { Agenda } from "./tipos.js";

export interface OpcoesProtecao {
  intervaloMs?: number;
  /** Milissegundos. */
  relogio?: () => number;
  esperar?: (ms: number) => Promise<void>;
}

const TTL_CURTO_MS = 30_000;
const TTL_LONGO_MS = 10 * 60_000;

export function comProtecao(agenda: Agenda, opcoes: OpcoesProtecao = {}): Agenda {
  const intervaloMs = opcoes.intervaloMs ?? 500;
  const relogio = opcoes.relogio ?? (() => Date.now());
  const esperar = opcoes.esperar ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  let cadeia: Promise<unknown> = Promise.resolve();
  let ultimoInicio: number | null = null;

  function enfileirar<T>(fn: () => Promise<T>): Promise<T> {
    const p = cadeia.then(async () => {
      if (ultimoInicio !== null) {
        const falta = ultimoInicio + intervaloMs - relogio();
        if (falta > 0) await esperar(falta);
      }
      ultimoInicio = relogio();
      return fn();
    });
    cadeia = p.then(
      () => undefined,
      () => undefined,
    );
    return p;
  }

  const cache = new Map<string, { expira: number; valor: unknown }>();
  const emAndamento = new Map<string, Promise<unknown>>();
  let geracao = 0;

  function chamar<T>(metodo: string, args: unknown[], ttlMs: number | null, fn: () => Promise<T>): Promise<T> {
    const chave = metodo + JSON.stringify(args);
    if (ttlMs !== null) {
      const guardado = cache.get(chave);
      if (guardado && relogio() < guardado.expira) return Promise.resolve(guardado.valor as T);
    }
    const voando = emAndamento.get(chave);
    if (voando) return voando as Promise<T>;

    const minhaGeracao = geracao;
    const p = enfileirar(fn).then(
      (valor) => {
        emAndamento.delete(chave);
        if (ttlMs !== null && minhaGeracao === geracao) cache.set(chave, { expira: relogio() + ttlMs, valor });
        return valor;
      },
      (e: unknown) => {
        emAndamento.delete(chave);
        if ((e as { codigo?: string } | null)?.codigo === "SESSAO_EXPIRADA") {
          geracao++;
          cache.clear();
        }
        throw e;
      },
    );
    emAndamento.set(chave, p);
    return p;
  }

  /** Gravação: na fila, nunca em cache; ao terminar (com ou sem erro), as leituras guardadas deixam de valer. */
  function gravar<T>(fn: () => Promise<T>): Promise<T> {
    const invalidar = () => {
      geracao++;
      cache.clear();
    };
    return enfileirar(fn).then(
      (v) => {
        invalidar();
        return v;
      },
      (e: unknown) => {
        invalidar();
        throw e;
      },
    );
  }

  return {
    listarProfissionais: () => chamar("listarProfissionais", [], TTL_LONGO_MS, () => agenda.listarProfissionais()),
    listarServicos: (agendaId) => chamar("listarServicos", [agendaId], TTL_LONGO_MS, () => agenda.listarServicos(agendaId)),
    horariosLivres: (p) => chamar("horariosLivres", [p], TTL_CURTO_MS, () => agenda.horariosLivres(p)),
    consultas: (p) => chamar("consultas", [p], TTL_CURTO_MS, () => agenda.consultas(p)),
    buscarPaciente: (termo) => chamar("buscarPaciente", [termo], null, () => agenda.buscarPaciente(termo)),
    // Diagnóstico: direto, sem fila nem cache — precisa responder justamente quando o Doctoralia trava.
    estado: () => agenda.estado(),

    // Conferências da escrita: sempre lidas na hora (sem cache), mas na fila.
    horarioLivre: (p) => enfileirar(() => agenda.horarioLivre(p)),
    lerConsulta: (id) => enfileirar(() => agenda.lerConsulta(id)),
    lerPaciente: (id) => enfileirar(() => agenda.lerPaciente(id)),
    criarPaciente: (p) => gravar(() => agenda.criarPaciente(p)),
    trocarTelefone: (p) => gravar(() => agenda.trocarTelefone(p)),
    criarConsulta: (p) => gravar(() => agenda.criarConsulta(p)),
    moverConsulta: (p) => gravar(() => agenda.moverConsulta(p)),
    cancelarConsulta: (p) => gravar(() => agenda.cancelarConsulta(p)),
  };
}
