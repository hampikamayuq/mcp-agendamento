import { expect, test } from "vitest";
import { comProtecao } from "../src/agenda/protecao.js";
import { criarAgendaFalsa } from "../src/agenda/falso.js";
import { ErroAgenda, type Agenda } from "../src/agenda/tipos.js";

function relogioFalso() {
  let t = 0;
  return {
    relogio: () => t,
    esperar: async (ms: number) => {
      t += ms;
    },
    avancar: (ms: number) => {
      t += ms;
    },
  };
}

const horarios = [{ agendaId: 1, inicio: "2030-01-10T09:00:00", fim: "2030-01-10T09:30:00" }];
const p = { agendaId: 1, servicoId: 5, de: "2030-01-10", ate: "2030-01-10" };

test("cache de 30 s para horariosLivres", async () => {
  const f = criarAgendaFalsa({ horarios });
  const r = relogioFalso();
  const a = comProtecao(f, r);
  const primeiro = await a.horariosLivres(p);
  r.avancar(10_000);
  expect(await a.horariosLivres(p)).toEqual(primeiro);
  expect(f.chamadas.filter((c) => c === "horariosLivres").length).toBe(1);
  r.avancar(21_000);
  await a.horariosLivres(p);
  expect(f.chamadas.filter((c) => c === "horariosLivres").length).toBe(2);
});

test("cache de 10 min para profissionais e servicos", async () => {
  const f = criarAgendaFalsa({ servicos: { 1: [] } });
  const r = relogioFalso();
  const a = comProtecao(f, r);
  await a.listarProfissionais();
  await a.listarServicos(1);
  r.avancar(9 * 60_000);
  await a.listarProfissionais();
  await a.listarServicos(1);
  expect(f.chamadas.length).toBe(2);
  r.avancar(2 * 60_000);
  await a.listarProfissionais();
  await a.listarServicos(1);
  expect(f.chamadas.length).toBe(4);
});

test("buscarPaciente e estado não usam cache", async () => {
  const f = criarAgendaFalsa();
  const a = comProtecao(f, relogioFalso());
  await a.buscarPaciente("x");
  await a.buscarPaciente("x");
  await a.estado();
  await a.estado();
  expect(f.chamadas).toEqual(["buscarPaciente", "buscarPaciente", "estado", "estado"]);
});

test("três chamadas diferentes juntas: inícios a 0, 500 e 1000 ms, uma por vez", async () => {
  const r = relogioFalso();
  const inicios: number[] = [];
  let emAndamento = 0;
  let maximo = 0;
  const base = criarAgendaFalsa({ horarios });
  const lenta: Agenda = {
    ...base,
    async horariosLivres(q) {
      inicios.push(r.relogio());
      emAndamento++;
      maximo = Math.max(maximo, emAndamento);
      await Promise.resolve();
      await Promise.resolve();
      emAndamento--;
      return base.horariosLivres(q);
    },
  };
  const a = comProtecao(lenta, r);
  await Promise.all([
    a.horariosLivres({ ...p, agendaId: 1 }),
    a.horariosLivres({ ...p, agendaId: 2 }),
    a.horariosLivres({ ...p, agendaId: 3 }),
  ]);
  expect(inicios).toEqual([0, 500, 1000]);
  expect(maximo).toBe(1);
});

test("acerto de cache não passa pela fila nem conta no espaçamento", async () => {
  const r = relogioFalso();
  const f = criarAgendaFalsa({ horarios });
  const a = comProtecao(f, r);
  await a.horariosLivres(p);
  await a.horariosLivres(p);
  await a.horariosLivres(p);
  expect(r.relogio()).toBe(0);
  await a.horariosLivres({ ...p, agendaId: 2 });
  expect(r.relogio()).toBe(500);
});

test("duas chamadas iguais simultâneas compartilham uma só chamada", async () => {
  const f = criarAgendaFalsa({ horarios });
  const a = comProtecao(f, relogioFalso());
  const [x, y] = await Promise.all([a.buscarPaciente("t"), a.buscarPaciente("t")]);
  expect(x).toEqual(y);
  expect(f.chamadas).toEqual(["buscarPaciente"]);
});

test("estado vai direto ao adaptador: não espera a fila do Doctoralia", async () => {
  const f = criarAgendaFalsa({ horarios });
  let solta!: () => void;
  const trava = new Promise<void>((r) => (solta = r));
  const lenta: Agenda = { ...f, listarProfissionais: async () => (await trava, []) };
  const a = comProtecao(lenta, relogioFalso());
  const presa = a.listarProfissionais(); // ocupa a fila
  await expect(a.estado()).resolves.toMatchObject({ adaptador: "falso" });
  solta();
  await presa;
});

test("SESSAO_EXPIRADA não fica em cache e esvazia todo o cache", async () => {
  const f = criarAgendaFalsa({ horarios });
  const a = comProtecao(f, relogioFalso());
  await a.horariosLivres(p);
  await a.listarProfissionais();
  expect(f.chamadas.length).toBe(2);
  f.falharCom(new ErroAgenda("SESSAO_EXPIRADA", "caiu"));
  await expect(a.horariosLivres({ ...p, agendaId: 2 })).rejects.toMatchObject({ codigo: "SESSAO_EXPIRADA" });
  f.falharCom(null);
  await a.horariosLivres(p);
  await a.listarProfissionais();
  expect(f.chamadas.length).toBe(2 + 1 + 2);
  await a.horariosLivres({ ...p, agendaId: 2 });
  expect(f.chamadas.length).toBe(6);
});

test("outra rejeição não é guardada em cache, mas não esvazia o cache", async () => {
  const f = criarAgendaFalsa({ horarios });
  const a = comProtecao(f, relogioFalso());
  await a.horariosLivres(p);
  f.falharCom(new ErroAgenda("DOCTORALIA_FORA", "fora"));
  await expect(a.horariosLivres({ ...p, agendaId: 2 })).rejects.toMatchObject({ codigo: "DOCTORALIA_FORA" });
  f.falharCom(null);
  await a.horariosLivres(p);
  expect(f.chamadas.length).toBe(2);
  await a.horariosLivres({ ...p, agendaId: 2 });
  expect(f.chamadas.length).toBe(3);
});
