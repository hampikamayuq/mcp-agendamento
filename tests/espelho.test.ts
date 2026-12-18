import { describe, expect, test } from "vitest";
import { criarAgendaFalsa } from "../src/agenda/falso.js";
import { ErroAgenda, type Consulta, type Profissional } from "../src/agenda/tipos.js";
import { espelhar, planejar, type ClienteCalendario, type EventoGoogle } from "../src/espelho/google.js";

const nomes = { 1: "Silva, Ana", 2: "Souza, Beto" };
const consulta = (id: number, extra: Partial<Consulta> = {}): Consulta => ({
  id,
  inicio: "2026-12-20T10:00:00",
  fim: "2026-12-20T10:30:00",
  agendaId: 1,
  profissional: "Silva, Ana",
  paciente: "Paciente Ficticio",
  servico: "Consulta",
  convenio: null,
  status: 1,
  primeiraVez: false,
  sala: null,
  ...extra,
});
const prof = (agendaId: number, nome: string): Profissional => ({
  agendaId, nome, especialidade: null, unidade: "U", unidadeId: 1, teleconsulta: false,
});
const vazio = { consultas: [], bloqueios: [], nomes };
const doGoogle = (e: EventoGoogle, id: string): EventoGoogle => ({ ...e, id: `g-${id}` });
const gerado = (c: Consulta) => planejar({ ...vazio, consultas: [c] }, []).criar[0]!;

describe("planejar", () => {
  test("evento novo vai para criar, com título, cor e doctoraliaId no formato do legado", () => {
    const p = planejar({ ...vazio, consultas: [consulta(5)] }, [], { cores: { silva: "4" } });
    expect(p.atualizar).toEqual([]);
    expect(p.apagar).toEqual([]);
    expect(p.criar).toHaveLength(1);
    const e = p.criar[0]!;
    expect(e.summary).toBe("Ana Silva · Paciente Ficticio — Consulta");
    expect(e.colorId).toBe("4");
    expect(e.extendedProperties?.private?.doctoraliaId).toBe("c5");
    expect(e.start).toEqual({ dateTime: "2026-12-20T10:00:00", timeZone: "America/Sao_Paulo" });
  });

  test("bloqueio: id b<id>, dia inteiro usa date, cinza e transparente", () => {
    const b = { id: 9, inicio: "2026-12-21T00:00:00", fim: "2026-12-22T00:00:00", diaInteiro: true, agendaIds: [1, 2], motivo: "Férias" };
    const e = planejar({ ...vazio, bloqueios: [b] }, []).criar[0]!;
    expect(e.extendedProperties?.private?.doctoraliaId).toBe("b9");
    expect(e.summary).toBe("Bloqueio · Ana Silva, Beto Souza — Férias");
    expect(e.start).toEqual({ date: "2026-12-21" });
    expect(e.colorId).toBe("8");
    expect(e.transparency).toBe("transparent");
  });

  test("mesmo doctoraliaId com horário diferente → atualizar", () => {
    const antigo = doGoogle(gerado(consulta(5, { inicio: "2026-12-20T09:00:00", fim: "2026-12-20T09:30:00" })), "5");
    const p = planejar({ ...vazio, consultas: [consulta(5)] }, [antigo]);
    expect(p.criar).toEqual([]);
    expect(p.apagar).toEqual([]);
    expect(p.atualizar).toHaveLength(1);
    expect(p.atualizar[0]![0]).toBe("g-5");
  });

  test("doctoraliaId que sumiu → apagar", () => {
    const p = planejar(vazio, [doGoogle(gerado(consulta(5)), "5")]);
    expect(p).toEqual({ criar: [], atualizar: [], apagar: ["g-5"] });
  });

  test("evento do Google sem doctoraliaId nunca é atualizado nem apagado", () => {
    const manual: EventoGoogle = { id: "g-manual", summary: "Almoço", start: { dateTime: "2026-12-20T12:00:00-03:00" }, end: { dateTime: "2026-12-20T13:00:00-03:00" } };
    expect(planejar(vazio, [manual])).toEqual({ criar: [], atualizar: [], apagar: [] });
    const comOutro = planejar({ ...vazio, consultas: [consulta(5)] }, [manual]);
    expect(comOutro.apagar).toEqual([]);
    expect(comOutro.atualizar).toEqual([]);
  });

  test("rodar duas vezes com o mesmo estado → tudo vazio", () => {
    const d = { ...vazio, consultas: [consulta(5), consulta(6, { agendaId: 2 })] };
    const criados = planejar(d, []).criar.map((e, i) => doGoogle(e, String(i)));
    expect(planejar(d, criados)).toEqual({ criar: [], atualizar: [], apagar: [] });
  });

  test("status cancelado não é criado e, se existia, é apagado", () => {
    const op = { statusCancelada: [3] };
    const c = consulta(5, { status: 3 });
    expect(planejar({ ...vazio, consultas: [c] }, [], op).criar).toEqual([]);
    const existia = doGoogle(gerado(consulta(5)), "5");
    expect(planejar({ ...vazio, consultas: [c] }, [existia], op).apagar).toEqual(["g-5"]);
  });
});

function calendarioFalso(existentes: EventoGoogle[] = [], falhas: { criar?: boolean; apagar?: boolean } = {}) {
  const escritas: string[] = [];
  const leituras: { timeMin: string; timeMax: string }[] = [];
  const cliente: ClienteCalendario = {
    async listar(_c, timeMin, timeMax) {
      leituras.push({ timeMin, timeMax });
      return existentes;
    },
    async criar() {
      escritas.push("criar");
      if (falhas.criar) throw new Error("falhou");
    },
    async atualizar() {
      escritas.push("atualizar");
    },
    async apagar() {
      escritas.push("apagar");
      if (falhas.apagar) throw new Error("falhou");
    },
  };
  return { cliente, escritas, leituras };
}
const cfg = { calendarioId: "cal", dias: 30 };
const agora = new Date("2026-12-18T15:00:00Z");
const agendaCom = (consultas: Consulta[]) =>
  criarAgendaFalsa({ profissionais: [prof(1, "Silva, Ana"), prof(2, "Souza, Beto")], consultas });

describe("espelhar", () => {
  test.each([
    ["SESSAO_EXPIRADA"],
    ["DOCTORALIA_FORA"],
  ] as const)("rejeição %s da agenda → o erro sobe e nenhuma escrita é feita", async (codigo) => {
    const existentes = [doGoogle(gerado(consulta(5)), "5")];
    const cal = calendarioFalso(existentes);
    const agenda = agendaCom([]);
    agenda.falharCom(new ErroAgenda(codigo, "fora"));
    await expect(espelhar(agenda, cal.cliente, cfg, agora)).rejects.toMatchObject({ codigo });
    expect(cal.escritas).toEqual([]);
  });

  test("janela: hoje em São Paulo até hoje + dias, com -03:00", async () => {
    const cal = calendarioFalso();
    await espelhar(agendaCom([]), cal.cliente, cfg, agora);
    expect(cal.leituras).toEqual([
      { timeMin: "2026-12-18T03:00:00.000Z", timeMax: "2027-01-18T02:59:59.000Z" },
    ]);
  });

  test("escreve na ordem criar → atualizar → apagar e devolve só contagens", async () => {
    const mudado = doGoogle(gerado(consulta(6, { inicio: "2026-12-20T08:00:00", fim: "2026-12-20T08:30:00" })), "6");
    const sumido = doGoogle(gerado(consulta(7)), "7");
    const cal = calendarioFalso([sumido, mudado]);
    const r = await espelhar(agendaCom([consulta(5), consulta(6)]), cal.cliente, cfg, agora);
    expect(cal.escritas).toEqual(["criar", "atualizar", "apagar"]);
    expect(r).toEqual({ criar: 1, atualizar: 1, apagar: 1 });
  });

  test("apagar que falha é ignorado; criar que falha rejeita", async () => {
    const sumido = doGoogle(gerado(consulta(7)), "7");
    const ok = calendarioFalso([sumido], { apagar: true });
    await expect(espelhar(agendaCom([]), ok.cliente, cfg, agora)).resolves.toEqual({ criar: 0, atualizar: 0, apagar: 1 });
    const ruim = calendarioFalso([], { criar: true });
    await expect(espelhar(agendaCom([consulta(5)]), ruim.cliente, cfg, agora)).rejects.toThrow("falhou");
  });

  test("não toca em evento sem doctoraliaId", async () => {
    const manual: EventoGoogle = { id: "g-m", summary: "Almoço", start: { date: "2026-12-20" }, end: { date: "2026-12-21" } };
    const cal = calendarioFalso([manual]);
    await espelhar(agendaCom([]), cal.cliente, cfg, agora);
    expect(cal.escritas).toEqual([]);
  });

  test("trava: apagar >20 e >metade dos espelhados → erro e nenhuma escrita", async () => {
    const existentes = Array.from({ length: 30 }, (_, i) => doGoogle(gerado(consulta(100 + i)), String(i)));
    const cal = calendarioFalso(existentes);
    // leitura vazia do Doctoralia: apagaria 30 de 30
    await expect(espelhar(agendaCom([]), cal.cliente, cfg, agora)).rejects.toThrow(
      "espelho: apagaria 30 de 30 eventos; abortado por segurança",
    );
    expect(cal.escritas).toEqual([]);
  });

  test("trava não dispara com 20 ou menos, nem com 21 que não passam da metade", async () => {
    const vinte = Array.from({ length: 20 }, (_, i) => doGoogle(gerado(consulta(100 + i)), String(i)));
    await expect(espelhar(agendaCom([]), calendarioFalso(vinte).cliente, cfg, agora)).resolves.toMatchObject({ apagar: 20 });

    const todas = Array.from({ length: 50 }, (_, i) => consulta(200 + i));
    const existentes = todas.map((c, i) => doGoogle(gerado(c), String(i)));
    // mantém 29 e apaga 21 de 50 (menos que a metade)
    const cal = calendarioFalso(existentes);
    await expect(espelhar(agendaCom(todas.slice(0, 29)), cal.cliente, cfg, agora)).resolves.toMatchObject({ apagar: 21 });
  });
});

describe("nomes vêm da resposta dos eventos, como no legado", () => {
  test("consulta: título e descrição usam nomeDe(profissional) e cor pelo mesmo nome", () => {
    const c = consulta(5, { profissional: "Sobrenome Teste, Nome", paciente: "Paciente Ficticio", servico: "Retorno" });
    const e = planejar({ consultas: [c], bloqueios: [], nomes: {} }, [], { cores: { "sobrenome teste": "6" } }).criar[0]!;
    expect(e.summary).toBe("Nome Sobrenome Teste · Paciente Ficticio — Retorno");
    expect(e.description).toContain("Profissional: Nome Sobrenome Teste");
    expect(e.colorId).toBe("6");
  });

  test("bloqueio: nomes vêm de nomesAgendas; sem entrada, usa o id", () => {
    const b = (agendaIds: number[]) => ({ id: 1, inicio: "2026-12-21T10:00:00", fim: "2026-12-21T11:00:00", diaInteiro: false, agendaIds, motivo: null });
    const nm = { 7: "Sobrenome Teste, Nome" };
    expect(planejar({ consultas: [], bloqueios: [b([7])], nomes: nm }, []).criar[0]!.summary).toBe("Bloqueio · Nome Sobrenome Teste");
    expect(planejar({ consultas: [], bloqueios: [b([99])], nomes: nm }, []).criar[0]!.summary).toBe("Bloqueio · 99");
  });

  test("espelhar não chama listarProfissionais", async () => {
    const agenda = agendaCom([consulta(5)]);
    await espelhar(agenda, calendarioFalso().cliente, cfg, agora);
    expect(agenda.chamadas).toEqual(["consultas"]);
  });

  test("trava conta doctoraliaIds distintos no denominador", async () => {
    // 30 ids distintos + 40 repetições = 70 eventos; apagaria 30 de 30 distintos (>metade), mas só 30 de 70 brutos.
    const distintos = Array.from({ length: 30 }, (_, i) => doGoogle(gerado(consulta(300 + i)), String(i)));
    const repetidos = Array.from({ length: 40 }, (_, i) => doGoogle(gerado(consulta(300 + (i % 30))), `r${i}`));
    await expect(espelhar(agendaCom([]), calendarioFalso([...distintos, ...repetidos]).cliente, cfg, agora)).rejects.toThrow("apagaria 30 de 30");
  });
});
