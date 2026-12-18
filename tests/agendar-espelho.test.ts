import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agendarEspelho } from "../src/espelho/agendar.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("agendarEspelho", () => {
  it("roda ao iniciar e a cada intervalo", async () => {
    const executar = vi.fn(async () => {});
    const a = agendarEspelho(executar, 1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(executar).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(executar).toHaveBeenCalledTimes(3);
    a.parar();
    await vi.advanceTimersByTimeAsync(5000);
    expect(executar).toHaveBeenCalledTimes(3);
  });

  it("nunca sobrepõe: rodada lenta faz as seguintes serem puladas", async () => {
    let ativas = 0;
    let maximo = 0;
    const executar = vi.fn(async () => {
      ativas++;
      maximo = Math.max(maximo, ativas);
      await new Promise((r) => setTimeout(r, 2500));
      ativas--;
    });
    const a = agendarEspelho(executar, 1000);
    await vi.advanceTimersByTimeAsync(2400); // ticks em 1000 e 2000 caem durante a 1ª rodada
    expect(executar).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200); // 1ª termina em 2500
    await vi.advanceTimersByTimeAsync(500); // tick em 3000 roda
    expect(executar).toHaveBeenCalledTimes(2);
    expect(maximo).toBe(1);
    a.parar();
  });

  it("sobrevive a falha: a próxima rodada acontece", async () => {
    const executar = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("segredo do evento"))
      .mockResolvedValue(undefined);
    const a = agendarEspelho(executar, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(executar).toHaveBeenCalledTimes(2);
    a.parar();
  });
});
