import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { criarAgendaSessao } from "../src/agenda/sessao/adaptador.js";
import { classificarResposta, mensagemSegura, type Navegador } from "../src/agenda/sessao/navegador.js";
import { parametrosBuscaPaciente, parametrosHorarios } from "../src/agenda/sessao/parametros.js";
import { ErroAgenda } from "../src/agenda/tipos.js";

const ler = (nome: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${nome}.json`, import.meta.url), "utf8"));

type Chamada = { metodo: string; caminho: string; opcoes?: { consulta?: Record<string, string>; corpo?: unknown } };

function falso(resposta: (c: Chamada) => unknown | Promise<unknown>) {
  const chamadas: Chamada[] = [];
  const nav: Navegador = {
    async pedir(metodo, caminho, opcoes) {
      const c = { metodo, caminho, opcoes };
      chamadas.push(c);
      return resposta(c);
    },
    async fechar() {},
  };
  return { nav, chamadas };
}

const agora = () => new Date("2026-12-18T10:00:00-03:00");

/** Responde serviços no caminho de serviços e `horarios` no resto. */
const comServicos = (horarios: () => unknown) => (c: Chamada) =>
  c.caminho.endsWith("/services") ? ler("servicos") : horarios();

describe("adaptador de sessão", () => {
  it("listarProfissionais: GET /api/schedules/for-booking", async () => {
    const { nav, chamadas } = falso(() => ler("agendas"));
    const r = await criarAgendaSessao(nav, agora).listarProfissionais();
    expect(r).toHaveLength(2);
    expect(chamadas).toEqual([{ metodo: "GET", caminho: "/api/schedules/for-booking", opcoes: undefined }]);
  });

  it("listarServicos: GET /api/v3/schedules/7/services", async () => {
    const { nav, chamadas } = falso(() => ler("servicos"));
    const r = await criarAgendaSessao(nav, agora).listarServicos(7);
    expect(r).toHaveLength(2);
    expect(chamadas[0]).toMatchObject({ metodo: "GET", caminho: "/api/v3/schedules/7/services" });
  });

  it("horariosLivres: GET /api/schedules/7/slots com os parâmetros de parametros.ts", async () => {
    const { nav, chamadas } = falso(comServicos(() => ler("horarios")));
    const p = { agendaId: 1001, servicoId: 501, de: "2026-12-18", ate: "2026-12-20" };
    const r = await criarAgendaSessao(nav, agora).horariosLivres(p);
    expect(r).toHaveLength(2);
    expect(chamadas.map((c) => c.caminho)).toEqual(["/api/v3/schedules/1001/services", "/api/schedules/1001/slots"]);
    expect(chamadas[1]!.metodo).toBe("GET");
    expect(chamadas[1]!.opcoes?.consulta).toEqual(parametrosHorarios(p));
    expect(chamadas[1]!.opcoes?.consulta).toEqual({ startDate: "2026-12-18", endDate: "2026-12-21" });
  });

  it("horariosLivres: serviço que não é do profissional → NAO_ENCONTRADO, sem pedir a grade", async () => {
    const { nav, chamadas } = falso(comServicos(() => ler("horarios")));
    const p = { agendaId: 1001, servicoId: 999, de: "2026-12-18", ate: "2026-12-20" };
    await expect(criarAgendaSessao(nav, agora).horariosLivres(p)).rejects.toMatchObject({ codigo: "NAO_ENCONTRADO" });
    expect(chamadas).toHaveLength(1);
  });

  describe("horariosLivres encaixa a duração do serviço na grade", () => {
    const grade = (slots: [string, string, boolean?][]) => ({
      days: [
        {
          date: "2026-12-18",
          freeSlots: [
            {
              scheduleId: 1001,
              slots: slots.map(([start, end, isBusy]) => ({
                start: `2026-12-18T${start}:00`,
                end: `2026-12-18T${end}:00`,
                isBusy: isBusy === true,
              })),
            },
          ],
        },
      ],
    });
    const pedir = (servicoId: number, slots: [string, string, boolean?][]) =>
      criarAgendaSessao(falso(comServicos(() => grade(slots))).nav, agora).horariosLivres({
        agendaId: 1001,
        servicoId,
        de: "2026-12-18",
        ate: "2026-12-18",
      });
    const horas = (r: { inicio: string; fim: string }[]) => r.map((h) => `${h.inicio.slice(11, 16)}-${h.fim.slice(11, 16)}`);

    it("serviço de 30 min numa grade de 15: só inícios com dois horários livres seguidos", async () => {
      // 14:00 14:15 livres, 14:30 ocupado, 14:45 livre sozinho, 15:15 15:30 15:45 livres
      const r = await pedir(501, [
        ["14:00", "14:15"],
        ["14:15", "14:30"],
        ["14:30", "14:45", true],
        ["14:45", "15:00"],
        ["15:15", "15:30"],
        ["15:30", "15:45"],
        ["15:45", "16:00"],
      ]);
      expect(horas(r)).toEqual(["14:00-14:30", "15:15-15:45", "15:30-16:00"]);
    });

    it("serviço de 15 min numa grade de 30: todo horário livre serve e o fim é início + 15", async () => {
      const r = await pedir(502, [
        ["14:00", "14:30"],
        ["14:30", "15:00", true],
        ["15:00", "15:30"],
      ]);
      expect(horas(r)).toEqual(["14:00-14:15", "15:00-15:15"]);
    });

    it("buraco na grade (sem horário entre os dois) não conta como seguido", async () => {
      const r = await pedir(501, [
        ["14:00", "14:15"],
        ["14:30", "14:45"],
      ]);
      expect(r).toEqual([]);
    });
  });

  describe("horariosLivres confere o resultado com o pedido", () => {
    const resposta = (slots: { scheduleId: number; start: string; end: string }[]) => ({
      days: [
        {
          date: "2026-12-18",
          freeSlots: slots.map((s) => ({
            scheduleId: s.scheduleId,
            slots: [{ start: s.start, end: s.end, isBusy: false, busyState: null }],
          })),
        },
      ],
    });
    const p = { agendaId: 1001, servicoId: 501, de: "2026-12-18", ate: "2026-12-20" };

    it("descarta horários fora de de..ate ou de outra agenda", async () => {
      const { nav } = falso(comServicos(() =>
        resposta([
          { scheduleId: 1001, start: "2026-12-18T15:00:00", end: "2026-12-18T15:30:00" },
          { scheduleId: 1001, start: "2026-12-21T09:00:00", end: "2026-12-21T09:30:00" },
          { scheduleId: 1001, start: "2026-12-17T23:00:00", end: "2026-12-17T23:30:00" },
          { scheduleId: 9999, start: "2026-12-19T09:00:00", end: "2026-12-19T09:30:00" },
        ]),
      ));
      const r = await criarAgendaSessao(nav, agora).horariosLivres(p);
      expect(r).toEqual([{ agendaId: 1001, inicio: "2026-12-18T15:00:00", fim: "2026-12-18T15:30:00" }]);
    });

    it("formato de data inesperado vira DOCTORALIA_FORA, sem o conteúdo na mensagem", async () => {
      const { nav } = falso(comServicos(() =>
        resposta([{ scheduleId: 1001, start: "2026-12-18T15:00:00Z", end: "SEGREDO-18/12" }]),
      ));
      const e = await criarAgendaSessao(nav, agora)
        .horariosLivres(p)
        .catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ErroAgenda);
      expect((e as ErroAgenda).codigo).toBe("DOCTORALIA_FORA");
      expect((e as ErroAgenda).message).not.toContain("SEGREDO");
      expect((e as ErroAgenda).message).not.toContain("2026");
    });

    it("estado fica ok:false depois de um formato inesperado", async () => {
      let ruim = false;
      const { nav } = falso((c) =>
        c.caminho.endsWith("/services")
          ? ler("servicos")
          : ruim
            ? resposta([{ scheduleId: 1001, start: "x", end: "y" }])
            : ler("agendas"),
      );
      const ag = criarAgendaSessao(nav, agora);
      await ag.listarProfissionais();
      expect((await ag.estado()).ok).toBe(true);
      ruim = true;
      await expect(ag.horariosLivres(p)).rejects.toMatchObject({ codigo: "DOCTORALIA_FORA" });
      expect((await ag.estado()).ok).toBe(false);
    });
  });

  it("consultas: POST /api/calendarevents; schedules vazio sem agendaId, [7] com", async () => {
    const { nav, chamadas } = falso(() => ler("eventos"));
    const ag = criarAgendaSessao(nav, agora);
    const r = await ag.consultas({ de: "2026-12-18", ate: "2026-12-20" });
    expect(r.consultas).toHaveLength(1);
    await ag.consultas({ de: "2026-12-18", ate: "2026-12-20", agendaId: 7 });
    expect(chamadas[0]).toMatchObject({
      metodo: "POST",
      caminho: "/api/calendarevents",
      opcoes: { corpo: { from: "2026-12-18", to: "2026-12-20T23:59:59", schedules: [] } },
    });
    expect((chamadas[1]!.opcoes!.corpo as { schedules: number[] }).schedules).toEqual([7]);
  });

  it("buscarPaciente: GET /api/patients/search com os parâmetros de parametros.ts", async () => {
    const { nav, chamadas } = falso(() => ler("pacientes"));
    const r = await criarAgendaSessao(nav, agora).buscarPaciente("teste");
    expect(r).toHaveLength(2);
    expect(chamadas[0]).toMatchObject({ metodo: "GET", caminho: "/api/patients/search" });
    expect(chamadas[0]!.opcoes?.consulta).toEqual(parametrosBuscaPaciente("teste"));
  });

  it("estado: ok:false antes de qualquer pedido, ok:true com a hora da última leitura, ok:false após SESSAO_EXPIRADA, sem lançar", async () => {
    let cair = false;
    const { nav } = falso(() => {
      if (cair) throw new ErroAgenda("SESSAO_EXPIRADA", "x");
      return ler("agendas");
    });
    const ag = criarAgendaSessao(nav, agora);
    expect(await ag.estado()).toEqual({ ok: false, adaptador: "sessao", ultimaLeitura: null });
    await ag.listarProfissionais();
    expect(await ag.estado()).toEqual({ ok: true, adaptador: "sessao", ultimaLeitura: agora().toISOString() });
    cair = true;
    await expect(ag.listarProfissionais()).rejects.toMatchObject({ codigo: "SESSAO_EXPIRADA" });
    const e = await ag.estado();
    expect(e.ok).toBe(false);
    expect(e.adaptador).toBe("sessao");
  });

  it("estado: ok:false após qualquer leitura que falhe (DOCTORALIA_FORA), ok:true na próxima que der certo", async () => {
    let cair = false;
    const { nav } = falso(() => {
      if (cair) throw new ErroAgenda("DOCTORALIA_FORA", "x");
      return ler("agendas");
    });
    const ag = criarAgendaSessao(nav, agora);
    await ag.listarProfissionais();
    cair = true;
    await expect(ag.listarProfissionais()).rejects.toMatchObject({ codigo: "DOCTORALIA_FORA" });
    expect((await ag.estado()).ok).toBe(false);
    cair = false;
    await ag.listarProfissionais();
    expect((await ag.estado()).ok).toBe(true);
  });

  it("SESSAO_EXPIRADA do navegador chega a quem chamou", async () => {
    const { nav } = falso(() => {
      throw new ErroAgenda("SESSAO_EXPIRADA", "x");
    });
    await expect(criarAgendaSessao(nav, agora).consultas({ de: "2026-12-18", ate: "2026-12-18" })).rejects.toMatchObject({
      codigo: "SESSAO_EXPIRADA",
    });
  });

  it("HTML no lugar de JSON vira DOCTORALIA_FORA em todas as operações", async () => {
    const { nav } = falso(() => "<html>");
    const ag = criarAgendaSessao(nav, agora);
    const p = { agendaId: 1, servicoId: 1, de: "2026-12-18", ate: "2026-12-18" };
    for (const chamar of [
      () => ag.listarProfissionais(),
      () => ag.listarServicos(1),
      () => ag.horariosLivres(p),
      () => ag.consultas(p),
      () => ag.buscarPaciente("x"),
    ]) {
      await expect(chamar()).rejects.toMatchObject({ codigo: "DOCTORALIA_FORA" });
    }
  });
});

describe("classificarResposta", () => {
  const codigo = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return (e as ErroAgenda).codigo;
    }
    return null;
  };

  it("401 e 403 sinalizam sessão caída", () => {
    expect(codigo(() => classificarResposta(401, ""))).toBe("SESSAO_EXPIRADA");
    expect(codigo(() => classificarResposta(403, "{}"))).toBe("SESSAO_EXPIRADA");
  });

  it("redirecionamentos 3xx (login) sinalizam sessão caída", () => {
    for (const st of [301, 302, 307]) {
      expect(codigo(() => classificarResposta(st, ""))).toBe("SESSAO_EXPIRADA");
    }
  });

  it("5xx e corpo não-JSON viram DOCTORALIA_FORA, com as mensagens fixas", () => {
    expect(codigo(() => classificarResposta(500, "{}"))).toBe("DOCTORALIA_FORA");
    expect(codigo(() => classificarResposta(503, "x"))).toBe("DOCTORALIA_FORA");
    expect(codigo(() => classificarResposta(200, "<html>"))).toBe("DOCTORALIA_FORA");
    expect(() => classificarResposta(200, "<html>")).toThrow("O Doctoralia não respondeu; tente de novo em alguns minutos.");
    expect(() => classificarResposta(401, "")).toThrow("A agenda está indisponível no momento; a equipe foi avisada.");
  });

  it("JSON válido devolve o valor lido", () => {
    expect(classificarResposta(200, '{"a":[1]}')).toEqual({ a: [1] });
    expect(classificarResposta(200, "[]")).toEqual([]);
  });
});

describe("mensagemSegura", () => {
  it("corta o Call log e não deixa token nem consulta", () => {
    const e = new Error(
      "apiRequestContext.fetch: Timeout 30000ms exceeded.\nCall log:\n  - → GET https://x/api/patients/search?query=maria\n  - authorization: Bearer abc123",
    );
    const m = mensagemSegura(e);
    expect(m).toContain("Timeout");
    for (const proibido of ["Bearer", "abc123", "maria", "Call log"]) expect(m).not.toContain(proibido);
  });

  it("remove a consulta de URL numa linha só", () => {
    const m = mensagemSegura(new Error("net::ERR at https://x/a?query=maria ok"));
    expect(m).not.toContain("maria");
    expect(m).toContain("ok");
  });

  it("aceita valor que não é Error e limita o tamanho", () => {
    expect(() => mensagemSegura("falhou")).not.toThrow();
    expect(() => mensagemSegura(undefined)).not.toThrow();
    expect(mensagemSegura(new Error("a".repeat(500))).length).toBeLessThanOrEqual(200);
  });
});
