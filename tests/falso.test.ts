import { expect, test } from "vitest";
import { criarAgendaFalsa } from "../src/agenda/falso.js";
import { ErroAgenda, type Profissional, type HorarioLivre } from "../src/agenda/tipos.js";

const profissionais: Profissional[] = [
  { agendaId: 1, nome: "Profissional Um", especialidade: "Dermatologia", unidade: "Unidade A", unidadeId: 10, teleconsulta: false },
  { agendaId: 2, nome: "Profissional Dois", especialidade: null, unidade: "Unidade A", unidadeId: 10, teleconsulta: true },
];
const horarios: HorarioLivre[] = [
  { agendaId: 1, inicio: "2030-01-10T09:00:00", fim: "2030-01-10T09:30:00" },
  { agendaId: 1, inicio: "2030-01-11T10:00:00", fim: "2030-01-11T10:30:00" },
  { agendaId: 2, inicio: "2030-01-10T11:00:00", fim: "2030-01-10T11:30:00" },
];

test("devolve o que recebeu e registra chamadas", async () => {
  const a = criarAgendaFalsa({
    profissionais,
    horarios,
    servicos: { 1: [{ id: 5, nome: "Consulta", duracaoMin: 30, preco: null }] },
    pacientes: [{ id: 1, nome: "Fulano de Teste", telefone: "21999990000" }],
  });
  expect(await a.listarProfissionais()).toEqual(profissionais);
  expect(await a.horariosLivres({ agendaId: 1, servicoId: 5, de: "2030-01-10", ate: "2030-01-10" })).toEqual([horarios[0]]);
  expect(await a.horariosLivres({ agendaId: 1, servicoId: 5, de: "2030-01-10", ate: "2030-01-11" })).toEqual([horarios[0], horarios[1]]);
  expect((await a.buscarPaciente("FULANO")).length).toBe(1);
  expect((await a.buscarPaciente("0000")).length).toBe(1);
  expect(await a.buscarPaciente("zzz")).toEqual([]);
  expect(await a.estado()).toEqual({ ok: true, adaptador: "falso", ultimaLeitura: null });
  expect(a.chamadas.slice(0, 2)).toEqual(["listarProfissionais", "horariosLivres"]);
});

test("listarServicos de agenda desconhecida rejeita NAO_ENCONTRADO", async () => {
  const a = criarAgendaFalsa({ profissionais });
  await expect(a.listarServicos(999)).rejects.toMatchObject({ codigo: "NAO_ENCONTRADO" });
});

test("consultas filtra por período e agenda", async () => {
  const c = (id: number, agendaId: number, dia: string) => ({
    id, inicio: `${dia}T09:00:00`, fim: `${dia}T09:30:00`, agendaId, profissional: "P",
    paciente: "Paciente Ficticio", servico: null, convenio: null, status: 1, primeiraVez: false, sala: null,
  });
  const a = criarAgendaFalsa({ consultas: [c(1, 1, "2030-01-10"), c(2, 2, "2030-01-10"), c(3, 1, "2030-01-20")] });
  expect((await a.consultas({ de: "2030-01-10", ate: "2030-01-15" })).consultas.map((x) => x.id)).toEqual([1, 2]);
  expect((await a.consultas({ de: "2030-01-10", ate: "2030-01-31", agendaId: 1 })).consultas.map((x) => x.id)).toEqual([1, 3]);
});

test("falharCom faz os métodos rejeitarem até receber null", async () => {
  const a = criarAgendaFalsa();
  a.falharCom(new ErroAgenda("SESSAO_EXPIRADA", "x"));
  const erro = await a.estado().catch((e) => e);
  expect(erro).toBeInstanceOf(ErroAgenda);
  expect(erro.name).toBe("ErroAgenda");
  expect(erro.codigo).toBe("SESSAO_EXPIRADA");
  a.falharCom(null);
  expect((await a.estado()).ok).toBe(true);
});
