export interface Temporizador {
  definir(fn: () => void, ms: number): unknown;
  limpar(id: unknown): void;
}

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
): { parar(): void } {
  let rodando = false;
  let parado = false;

  async function rodada(): Promise<void> {
    if (rodando || parado) return;
    rodando = true;
    try {
      await executar();
    } catch {
      // sobrevive: o chamador já registra a falha dentro de `executar`
    } finally {
      rodando = false;
    }
  }

  void rodada();
  const id = temporizador.definir(() => void rodada(), intervaloMs);
  return {
    parar() {
      parado = true;
      temporizador.limpar(id);
    },
  };
}
