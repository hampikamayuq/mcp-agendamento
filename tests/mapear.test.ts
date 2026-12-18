import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  mapearEventos,
  mapearHorarios,
  mapearPacientes,
  mapearProfissionais,
  mapearServicos,
} from "../src/agenda/sessao/mapear.js";
import { ErroAgenda } from "../src/agenda/tipos.js";

const ler = (nome: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${nome}.json`, import.meta.url), "utf8"));

// 10:00 em São Paulo, independente do TZ do processo.
const agora = new Date("2026-12-18T10:00:00-03:00");

describe("mapear", () => {
  it("profissionais: ignora inativa e marca teleconsulta", () => {
    const r = mapearProfissionais(ler("agendas"));
    expect(r).toHaveLength(2);
    expect(r[0]).toEqual({
      agendaId: 1001,
      nome: "Dra. Profissional Teste Um",
      especialidade: null,
      unidade: "Unidade Teste Centro",
      unidadeId: 11,
      teleconsulta: false,
    });
    expect(r[1]!.teleconsulta).toBe(true);
  });

  it("serviços: preço 0 vira null", () => {
    expect(mapearServicos(ler("servicos"))).toEqual([
      { id: 501, nome: "Consulta Teste", duracaoMin: 30, preco: 350 },
      { id: 502, nome: "Retorno Teste", duracaoMin: 15, preco: null },
    ]);
  });

  it("horários: só livres e futuros", () => {
    expect(mapearHorarios(ler("horarios"), agora)).toEqual([
      { agendaId: 1001, inicio: "2026-12-18T11:00:00", fim: "2026-12-18T11:30:00" },
      { agendaId: 1001, inicio: "2026-12-18T14:00:00", fim: "2026-12-18T14:30:00" },
    ]);
  });

  it("horários: 'agora' vem do relógio de São Paulo, não do TZ do processo", () => {
    // 12:30 UTC = 09:30 em São Paulo: sai o das 09:00, ficam os demais livres
    const r = mapearHorarios(ler("horarios"), new Date("2026-12-18T12:30:00Z"));
    expect(r.map((h) => h.inicio)).toEqual(["2026-12-18T11:00:00", "2026-12-18T14:00:00"]);
    // 03:00 UTC = 00:00 em São Paulo: o das 09:00 ainda vale
    const cedo = mapearHorarios(ler("horarios"), new Date("2026-12-18T03:00:00Z"));
    expect(cedo).toHaveLength(3);
  });

  it("eventos: nomesAgendas = displayName || name da mesma resposta", () => {
    const r = mapearEventos({
      schedules: { a: { id: 7, displayName: "Sobrenome Teste, Nome", name: "x" }, b: { id: 8, displayName: "", name: "Outro, Fulano" } },
      appointments: [],
      blocks: [],
    });
    expect(r.nomesAgendas).toEqual({ 7: "Sobrenome Teste, Nome", 8: "Outro, Fulano" });
  });

  it("eventos: tira fake e não traz observacoes", () => {
    const { consultas, bloqueios } = mapearEventos(ler("eventos"));
    expect(consultas).toHaveLength(1);
    expect(consultas[0]).toEqual({
      id: 9001,
      inicio: "2026-12-18T11:00:00",
      fim: "2026-12-18T11:30:00",
      agendaId: 1001,
      profissional: "Dra. Teste Um",
      paciente: "Paciente Teste Um",
      servico: "Consulta Teste",
      convenio: "Convenio Teste",
      status: 1,
      primeiraVez: true,
      sala: "Sala Teste",
    });
    expect("observacoes" in consultas[0]!).toBe(false);
    expect(bloqueios).toEqual([
      {
        id: 7001,
        inicio: "2026-12-18T15:00:00",
        fim: "2026-12-18T16:00:00",
        diaInteiro: false,
        agendaIds: [1001],
        motivo: "Reuniao teste",
      },
    ]);
  });

  it("eventos: entrada fake incompleta não derruba a resposta", () => {
    const { consultas } = mapearEventos({
      appointments: [
        { id: 1, fake: true },
        {
          id: 2, start: "2026-12-18T11:00:00", end: "2026-12-18T11:30:00", scheduleId: 1001,
          title: "Paciente Teste Um", status: 1,
        },
      ],
    });
    expect(consultas.map((c) => c.id)).toEqual([2]);
    // uma entrada real incompleta continua sendo erro
    expect(() => mapearEventos({ appointments: [{ id: 3 }] })).toThrow(ErroAgenda);
  });

  it("pacientes: só id, nome e telefone", () => {
    const r = mapearPacientes(ler("pacientes"));
    expect(r).toHaveLength(2);
    for (const p of r) expect(Object.keys(p).sort()).toEqual(["id", "nome", "telefone"]);
    expect(r[0]).toEqual({ id: 3001, nome: "Paciente Teste Um", telefone: "21900000001" });
    expect(r[1]!.telefone).toBeNull();
  });

  const casos: [string, (j: unknown) => unknown, string][] = [
    ["agendas", mapearProfissionais, "agendas"],
    ["servicos", mapearServicos, "servicos"],
    ["horarios", (j) => mapearHorarios(j, agora), "horarios"],
    ["eventos", mapearEventos, "eventos"],
    ["pacientes", mapearPacientes, "pacientes"],
  ];
  for (const [nome, fn, pedido] of casos) {
    it(`${nome}: formato inesperado vira DOCTORALIA_FORA`, () => {
      for (const entrada of ["<html>", null, {}]) {
        let erro: unknown;
        try {
          fn(entrada);
        } catch (e) {
          erro = e;
        }
        expect(erro).toBeInstanceOf(ErroAgenda);
        expect((erro as ErroAgenda).codigo).toBe("DOCTORALIA_FORA");
        expect((erro as ErroAgenda).message).toBe(
          `o Doctoralia respondeu num formato inesperado (${pedido})`,
        );
      }
    });
  }

  it("listas vazias válidas devolvem []", () => {
    expect(mapearProfissionais([])).toEqual([]);
    expect(mapearServicos([])).toEqual([]);
    expect(mapearPacientes([])).toEqual([]);
    expect(mapearHorarios({ days: [] }, agora)).toEqual([]);
    expect(mapearEventos({ appointments: [], blocks: [] })).toEqual({ consultas: [], bloqueios: [], nomesAgendas: {} });
  });
});
