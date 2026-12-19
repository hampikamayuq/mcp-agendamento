export interface Temporizador {
  definir(fn: () => void, ms: number): unknown;
  limpar(id: unknown): void;
}

const ESPERA_MAXIMA_MS = 60_000;

const temporizadorPadrao: Temporizador = {
  definir: (fn, ms) => setInterval(fn, ms),
  limpar: (id) => clearInterval(id as ReturnType<typeof setInterval>),
};

/**
 * Roda `executar` já e a cada `intervaloMs`, nunca duas ao mesmo tempo (uma rodada
 * que ainda não terminou faz a seguinte ser pulada). Falha não interrompe o ciclo.
 * A mensagem do erro não é registrada aqui: quem chama decide o que logar.
 */
export function agendarEspelho(
  executar: () => Promise<unknown>,
  intervaloMs: number,
  temporizador: Temporizador = temporizadorPadrao,
): { parar(): Promise<void>; rodarAgora(): void } {
  let rodando = false;
  let atual: Promise<void> = Promise.resolve();
  let parado = false;

  async function rodada(): Promise<void> {
    if (rodando || parado) return;
    rodando = true;
    atual = (async () => {
      try {
        await executar();
      } catch {
        // sobrevive: o chamador já registra a falha dentro de `executar`
      } finally {
        rodando = false;
      }
    })();
    await atual;
  }

  void rodada();
  const id = temporizador.definir(() => void rodada(), intervaloMs);
  return {
    /** Rodada extra (ex.: logo depois de uma escrita). Se já há uma em andamento, é pulada. */
    rodarAgora() {
      void rodada();
    },
    /** Resolve quando a rodada em andamento (se houver) termina; espera no máximo 60 s. */
    async parar() {
      parado = true;
      temporizador.limpar(id);
      if (!rodando) return;
      let limite: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        atual,
        new Promise<void>((r) => {
          limite = setTimeout(r, ESPERA_MAXIMA_MS);
        }),
      ]);
      clearTimeout(limite);
    },
  };
}
