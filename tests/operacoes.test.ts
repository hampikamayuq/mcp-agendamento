import { beforeEach, describe, expect, test } from "vitest";
import { criarAgendaFalsa, type AgendaFalsa } from "../src/agenda/falso.js";
import { ErroAgenda } from "../src/agenda/tipos.js";
import { executarOperacao, operacoesPara } from "../src/operacoes.js";

const agora = new Date("2026-12-18T10:00:00");
let falsa: AgendaFalsa;

beforeEach(() => {
  falsa = criarAgendaFalsa({
    profissionais: [
      { agendaId: 1, nome: "Profissional Um", especialidade: "Dermatologia", unidade: "Unidade A", unidadeId: 10, teleconsulta: false },
    ],
    servicos: { 1: [{ id: 5, nome: "Consulta", duracaoMin: 30, preco: null }] },
    horarios: [
      { agendaId: 1, inicio: "2026-12-19T09:00:00", fim: "2026-12-19T09:30:00" },
      { agendaId: 1, inicio: "2026-12-20T09:00:00", fim: "2026-12-20T09:30:00" },
    ],
    consultas: [
      { id: 1, inicio: "2026-12-10T09:00:00", fim: "2026-12-10T09:30:00", agendaId: 1, profissional: "Profissional Um", paciente: "Fulano de Teste", servico: "Consulta", convenio: null, status: 1, primeiraVez: true, sala: null },
    ],
    bloqueios: [{ id: 9, inicio: "2026-12-11T00:00:00", fim: "2026-12-11T23:59:00", diaInteiro: true, agendaIds: [1], motivo: null }],
    pacientes: [{ id: 1, nome: "Maria de Teste", telefone: "21999990000" }],
  });
});

test("nível 1 não enxerga operações de nível 2", () => {
  expect(operacoesPara(1).map((o) => o.nome)).toEqual([
    "listar_profissionais",
    "listar_servicos",
    "buscar_horarios_livres",
    "estado_do_acesso",
  ]);
  expect(operacoesPara(2).map((o) => o.nome)).toContain("buscar_paciente");
});

test("nível insuficiente → SEM_PERMISSAO, sem chamar a agenda", async () => {
  await expect(executarOperacao("buscar_paciente", 1, { termo: "maria" }, falsa, agora)).rejects.toMatchObject({
    codigo: "SEM_PERMISSAO",
  });
  await expect(executarOperacao("listar_consultas", 1, { de: "2026-12-10", ate: "2026-12-11" }, falsa, agora)).rejects.toMatchObject({
    codigo: "SEM_PERMISSAO",
  });
  expect(falsa.chamadas).toEqual([]);
});

test.each([
  [{ de: "2026-12-20", ate: "2026-12-19" }, /fim.*antes/i],
  [{ de: "2026-12-18", ate: "2027-01-02" }, /14 dias/],
  [{ de: "2026-12-17", ate: "2026-12-18" }, /passado/i],
  [{ de: "18/12/2026", ate: "2026-12-19" }, /AAAA-MM-DD/],
])("período inválido %j → ENTRADA_INVALIDA", async (periodo, msg) => {
  await expect(
    executarOperacao("buscar_horarios_livres", 1, { agenda_id: 1, servico_id: 1, ...periodo }, falsa, agora),
  ).rejects.toMatchObject({ codigo: "ENTRADA_INVALIDA", message: expect.stringMatching(msg) });
  expect(falsa.chamadas).toEqual([]);
});

test("14 dias exatos são aceitos", async () => {
  await expect(
    executarOperacao("buscar_horarios_livres", 1, { agenda_id: 1, servico_id: 5, de: "2026-12-18", ate: "2026-12-31" }, falsa, agora),
  ).resolves.toBeDefined();
});

test("operação inexistente → NAO_ENCONTRADO", async () => {
  await expect(executarOperacao("apagar_tudo", 2, {}, falsa, agora)).rejects.toMatchObject({ codigo: "NAO_ENCONTRADO" });
  expect(falsa.chamadas).toEqual([]);
});

test("listar_consultas com 32 dias → ENTRADA_INVALIDA com '31 dias'", async () => {
  await expect(
    executarOperacao("listar_consultas", 2, { de: "2026-11-01", ate: "2026-12-02" }, falsa, agora),
  ).rejects.toMatchObject({ codigo: "ENTRADA_INVALIDA", message: expect.stringMatching(/31 dias/) });
  expect(falsa.chamadas).toEqual([]);
});

test("listar_consultas aceita período no passado e devolve { consultas, bloqueios }", async () => {
  const r = await executarOperacao("listar_consultas", 2, { de: "2026-12-01", ate: "2026-12-15", agenda_id: 1 }, falsa, agora);
  expect(r).toMatchObject({ consultas: [{ id: 1 }], bloqueios: [{ id: 9 }] });
  expect(Object.keys(r as object).sort()).toEqual(["bloqueios", "consultas"]);
});

test("buscar_horarios_livres devolve { horarios: HorarioLivre[] } sem nenhum campo de paciente", async () => {
  const r = (await executarOperacao(
    "buscar_horarios_livres",
    1,
    { agenda_id: 1, servico_id: 5, de: "2026-12-19", ate: "2026-12-20" },
    falsa,
    agora,
  )) as { horarios: Record<string, unknown>[] };
  expect(Object.keys(r)).toEqual(["horarios"]);
  expect(r.horarios).toHaveLength(2);
  for (const h of r.horarios) expect(Object.keys(h).sort()).toEqual(["agendaId", "fim", "inicio"]);
  expect(JSON.stringify(r)).not.toMatch(/paciente|nome|telefone/i);
});

describe("demais operações", () => {
  test("listar_profissionais → { profissionais }", async () => {
    const r = await executarOperacao("listar_profissionais", 1, {}, falsa, agora);
    expect(r).toMatchObject({ profissionais: [{ agendaId: 1 }] });
  });
  test("listar_servicos → { servicos }; agenda inexistente → NAO_ENCONTRADO", async () => {
    expect(await executarOperacao("listar_servicos", 1, { agenda_id: 1 }, falsa, agora)).toMatchObject({ servicos: [{ id: 5 }] });
    await expect(executarOperacao("listar_servicos", 1, { agenda_id: 99 }, falsa, agora)).rejects.toMatchObject({ codigo: "NAO_ENCONTRADO" });
  });
  test("estado_do_acesso → objeto EstadoAcesso", async () => {
    expect(await executarOperacao("estado_do_acesso", 1, undefined, falsa, agora)).toEqual({ ok: true, adaptador: "falso", ultimaLeitura: null });
  });
  test("buscar_paciente → { pacientes }; termo curto → ENTRADA_INVALIDA", async () => {
    expect(await executarOperacao("buscar_paciente", 2, { termo: "maria" }, falsa, agora)).toMatchObject({ pacientes: [{ id: 1 }] });
    await expect(executarOperacao("buscar_paciente", 2, { termo: "ma" }, falsa, agora)).rejects.toMatchObject({
      codigo: "ENTRADA_INVALIDA",
      message: expect.stringMatching(/termo/),
    });
    expect(falsa.chamadas).toEqual(["buscarPaciente"]);
  });
  test("tipo errado → ENTRADA_INVALIDA nomeando o campo", async () => {
    await expect(executarOperacao("listar_servicos", 1, { agenda_id: "1" }, falsa, agora)).rejects.toMatchObject({
      codigo: "ENTRADA_INVALIDA",
      message: expect.stringMatching(/agenda_id/),
    });
    await expect(executarOperacao("listar_servicos", 1, { agenda_id: "1" }, falsa, agora)).rejects.toBeInstanceOf(ErroAgenda);
  });
});
