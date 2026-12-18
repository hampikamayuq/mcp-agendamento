import { describe, expect, it, vi } from "vitest";
import { comAviso, criarAvisador } from "../src/avisos.js";
import { criarAgendaFalsa } from "../src/agenda/falso.js";
import { ErroAgenda, type Agenda } from "../src/agenda/tipos.js";

const config = { usuario: "robo@exemplo.invalid", senhaApp: "senha-fake", para: ["equipe@exemplo.invalid"] };
const HORA = 3_600_000;

function montar() {
  let agora = 1_000_000;
  const enviar = vi.fn(async (_a: string, _t: string) => {});
  const avisador = criarAvisador(config, enviar, () => agora);
  return { enviar, avisador, avancar: (ms: number) => (agora += ms) };
}

describe("criarAvisador", () => {
  it("três falhas em 1 hora enviam um só e-mail", async () => {
    const { enviar, avisador, avancar } = montar();
    await avisador.sessaoCaiu();
    avancar(20 * 60_000);
    await avisador.sessaoCaiu();
    avancar(20 * 60_000);
    await avisador.sessaoCaiu();
    expect(enviar).toHaveBeenCalledTimes(1);
    const [assunto, texto] = enviar.mock.calls[0]!;
    expect(assunto).toBe("Robô Doctoralia: a sessão caiu — precisa logar de novo");
    expect(texto).toContain("agenda dos agentes e a cópia para o Google Calendar pararam");
    expect(texto).toContain("./scripts/relogar-daqui.sh");
    expect(texto).toContain("mcp-agendamento");
    expect(texto).not.toContain("doctoralia-sync");
  });

  it("nova falha após 6 h e 1 min envia de novo", async () => {
    const { enviar, avisador, avancar } = montar();
    await avisador.sessaoCaiu();
    avancar(6 * HORA + 60_000);
    await avisador.sessaoCaiu();
    expect(enviar).toHaveBeenCalledTimes(2);
  });

  it("não reenvia antes de 6 h", async () => {
    const { enviar, avisador, avancar } = montar();
    await avisador.sessaoCaiu();
    avancar(6 * HORA - 1);
    await avisador.sessaoCaiu();
    expect(enviar).toHaveBeenCalledTimes(1);
  });

  it("sessaoVoltou zera a contagem", async () => {
    const { enviar, avisador, avancar } = montar();
    await avisador.sessaoCaiu();
    avancar(60_000);
    avisador.sessaoVoltou();
    await avisador.sessaoCaiu();
    expect(enviar).toHaveBeenCalledTimes(2);
  });

  it("config nulo: nada é enviado e nada falha", async () => {
    const enviar = vi.fn(async () => {});
    const avisador = criarAvisador(null, enviar, () => 0);
    await expect(avisador.sessaoCaiu()).resolves.toBeUndefined();
    avisador.sessaoVoltou();
    expect(enviar).not.toHaveBeenCalled();
  });

  it("falha no envio não rejeita, escreve uma linha sem dados e tenta de novo na próxima", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    let agora = 0;
    const enviar = vi.fn(async () => {
      throw new Error("SMTP recusou robo@exemplo.invalid senha-fake");
    });
    const avisador = criarAvisador(config, enviar, () => agora);
    await expect(avisador.sessaoCaiu()).resolves.toBeUndefined();
    agora += 1000;
    await avisador.sessaoCaiu();
    expect(enviar).toHaveBeenCalledTimes(2);
    expect(stderr).toHaveBeenCalledWith("[avisos] falha ao enviar");
    const saida = JSON.stringify(stderr.mock.calls);
    expect(saida).not.toContain("exemplo.invalid");
    expect(saida).not.toContain("senha-fake");
    stderr.mockRestore();
  });

  it("falhas simultâneas enviam um só e-mail", async () => {
    const { enviar, avisador } = montar();
    await Promise.all([avisador.sessaoCaiu(), avisador.sessaoCaiu(), avisador.sessaoCaiu()]);
    expect(enviar).toHaveBeenCalledTimes(1);
  });
});

describe("comAviso", () => {
  const expirada = () => new ErroAgenda("SESSAO_EXPIRADA", "sessão expirada");

  function agendaQuebrada(erro: unknown): Agenda {
    const base = criarAgendaFalsa();
    return {
      ...base,
      listarProfissionais: () => Promise.reject(erro),
      estado: () => Promise.resolve({ ok: false, adaptador: "sessao", ultimaLeitura: null }),
    };
  }

  it("SESSAO_EXPIRADA chama sessaoCaiu e relança o mesmo erro", async () => {
    const avisador = { sessaoCaiu: vi.fn(async () => {}), sessaoVoltou: vi.fn() };
    const erro = expirada();
    const agenda = comAviso(agendaQuebrada(erro), avisador);
    await expect(agenda.listarProfissionais()).rejects.toBe(erro);
    expect(avisador.sessaoCaiu).toHaveBeenCalledTimes(1);
    expect(avisador.sessaoVoltou).not.toHaveBeenCalled();
  });

  it("não espera o envio e não deixa rejeição sem tratamento", async () => {
    const avisador = { sessaoCaiu: vi.fn(() => new Promise<void>(() => {})), sessaoVoltou: vi.fn() };
    const agenda = comAviso(agendaQuebrada(expirada()), avisador);
    await expect(agenda.listarProfissionais()).rejects.toMatchObject({ codigo: "SESSAO_EXPIRADA" });

    const avisador2 = { sessaoCaiu: vi.fn(() => Promise.reject(new Error("x"))), sessaoVoltou: vi.fn() };
    const agenda2 = comAviso(agendaQuebrada(expirada()), avisador2);
    await expect(agenda2.listarProfissionais()).rejects.toMatchObject({ codigo: "SESSAO_EXPIRADA" });
    await new Promise((r) => setTimeout(r, 0));
  });

  it("outros erros não avisam", async () => {
    const avisador = { sessaoCaiu: vi.fn(async () => {}), sessaoVoltou: vi.fn() };
    const agenda = comAviso(agendaQuebrada(new ErroAgenda("DOCTORALIA_FORA", "fora")), avisador);
    await expect(agenda.listarProfissionais()).rejects.toMatchObject({ codigo: "DOCTORALIA_FORA" });
    expect(avisador.sessaoCaiu).not.toHaveBeenCalled();
  });

  it("sucesso chama sessaoVoltou, mas estado() não", async () => {
    const avisador = { sessaoCaiu: vi.fn(async () => {}), sessaoVoltou: vi.fn() };
    const agenda = comAviso(criarAgendaFalsa(), avisador);
    await agenda.listarProfissionais();
    expect(avisador.sessaoVoltou).toHaveBeenCalledTimes(1);
    await agenda.estado();
    expect(avisador.sessaoVoltou).toHaveBeenCalledTimes(1);
    await comAviso(agendaQuebrada(expirada()), avisador).estado();
    expect(avisador.sessaoCaiu).not.toHaveBeenCalled();
  });
});
