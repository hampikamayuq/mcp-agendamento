import { beforeEach, describe, expect, it } from "vitest";
import { criarAgendaFalsa, type AgendaFalsa } from "../src/agenda/falso.js";
import { criarAgendaSessao } from "../src/agenda/sessao/adaptador.js";
import { corpoCriarConsulta, corpoCriarPaciente, mapearConsultaLida } from "../src/agenda/sessao/mapear.js";
import type { Navegador } from "../src/agenda/sessao/navegador.js";
import { configurarEscrita, normalizarInicio, normalizarPacienteNovo } from "../src/escrita.js";
import { executarOperacao, operacoesPara } from "../src/operacoes.js";

const agora = new Date("2026-12-18T10:00:00-03:00");
const ESCRITAS = ["preparar_agendamento", "preparar_remarcacao", "preparar_cancelamento", "confirmar_operacao"];

function nova(): AgendaFalsa {
  return criarAgendaFalsa({
    profissionais: [{ agendaId: 1, nome: "Dra. Teste", especialidade: null, unidade: "Unidade Teste", unidadeId: 10, teleconsulta: false }],
    servicos: { 1: [{ id: 5, nome: "Consulta Teste", duracaoMin: 30, preco: null }] },
    horarios: [
      { agendaId: 1, inicio: "2026-12-21T09:00:00", fim: "2026-12-21T09:30:00" },
      { agendaId: 1, inicio: "2026-12-21T10:00:00", fim: "2026-12-21T10:30:00" },
    ],
    pacientes: [{ id: 7, nome: "Paciente Teste Um", telefone: "21999990000" }],
  });
}

const pedir = (a: AgendaFalsa, nome: string, entrada: unknown, quem = "agente", nivel: 1 | 2 | 3 = 3, quando = agora) =>
  executarOperacao(nome, nivel, entrada, a, quando, quem) as Promise<any>;
const marcar = { agenda_id: 1, servico_id: 5, paciente_id: 7, inicio: "2026-12-21T09:00" };

describe("escrita desligada (padrão)", () => {
  beforeEach(() => configurarEscrita({ ligada: false }));

  it("as operações de escrita não existem, nem para nível 3", async () => {
    expect(operacoesPara(3).map((o) => o.nome)).not.toEqual(expect.arrayContaining(ESCRITAS));
    await expect(pedir(nova(), "preparar_agendamento", marcar)).rejects.toMatchObject({ codigo: "NAO_ENCONTRADO" });
    await expect(pedir(nova(), "confirmar_operacao", { codigo: "ABCDEFGH" })).rejects.toMatchObject({ codigo: "NAO_ENCONTRADO" });
  });
});

describe("escrita ligada", () => {
  let gravou = 0;
  beforeEach(() => {
    gravou = 0;
    configurarEscrita({ ligada: true, aoGravar: () => void gravou++ });
  });

  it("só o nível 3 vê e usa as operações de escrita", async () => {
    expect(operacoesPara(3).map((o) => o.nome)).toEqual(expect.arrayContaining(ESCRITAS));
    expect(operacoesPara(2).map((o) => o.nome).filter((n) => ESCRITAS.includes(n))).toEqual([]);
    await expect(pedir(nova(), "preparar_agendamento", marcar, "agente", 2)).rejects.toMatchObject({ codigo: "SEM_PERMISSAO" });
  });

  it("preparar não altera nada e devolve resumo e código; confirmar grava e lê de volta", async () => {
    const a = nova();
    const p = await pedir(a, "preparar_agendamento", marcar);
    expect(p.codigo).toMatch(/^[A-Z2-9]{8}$/);
    expect(p.validade_segundos).toBe(300);
    expect(p.resumo).toContain("Consulta Teste");
    expect(p.resumo).toContain("Dra. Teste");
    expect(p.resumo).toContain("Paciente Teste Um");
    expect(p.resumo).toContain("21/12/2026 às 09:00");
    expect(a.chamadas).not.toContain("criarConsulta");
    expect(gravou).toBe(0);

    const r = await pedir(a, "confirmar_operacao", { codigo: p.codigo });
    expect(r).toMatchObject({ operacao: "agendamento", inicio: "2026-12-21T09:00:00" });
    expect(await a.lerConsulta(r.consulta_id)).toMatchObject({ agendaId: 1, pacienteId: 7, servicoId: 5, cancelada: false });
    expect(gravou).toBe(1);
  });

  it("o mesmo código duas vezes devolve o mesmo resultado, sem duplicar", async () => {
    const a = nova();
    const p = await pedir(a, "preparar_agendamento", marcar);
    const r1 = await pedir(a, "confirmar_operacao", { codigo: p.codigo });
    const r2 = await pedir(a, "confirmar_operacao", { codigo: p.codigo.toLowerCase() });
    expect(r2).toEqual(r1);
    expect(a.chamadas.filter((c) => c === "criarConsulta")).toHaveLength(1);
  });

  it("duas confirmações simultâneas gravam uma vez só", async () => {
    const a = nova();
    const p = await pedir(a, "preparar_agendamento", marcar);
    const [r1, r2] = await Promise.all([
      pedir(a, "confirmar_operacao", { codigo: p.codigo }),
      pedir(a, "confirmar_operacao", { codigo: p.codigo }),
    ]);
    expect(r2).toEqual(r1);
    expect(a.chamadas.filter((c) => c === "criarConsulta")).toHaveLength(1);
  });

  it("horário que não está livre → HORARIO_OCUPADO já na preparação", async () => {
    await expect(pedir(nova(), "preparar_agendamento", { ...marcar, inicio: "2026-12-21T09:30" })).rejects.toMatchObject({
      codigo: "HORARIO_OCUPADO",
    });
  });

  it("horário tomado entre preparar e confirmar → HORARIO_OCUPADO, nada gravado e o código morre", async () => {
    const a = nova();
    const p1 = await pedir(a, "preparar_agendamento", marcar, "agente-a");
    const p2 = await pedir(a, "preparar_agendamento", marcar, "agente-b");
    await pedir(a, "confirmar_operacao", { codigo: p1.codigo }, "agente-a");
    await expect(pedir(a, "confirmar_operacao", { codigo: p2.codigo }, "agente-b")).rejects.toMatchObject({ codigo: "HORARIO_OCUPADO" });
    expect(a.chamadas.filter((c) => c === "criarConsulta")).toHaveLength(1);
    await expect(pedir(a, "confirmar_operacao", { codigo: p2.codigo }, "agente-b")).rejects.toMatchObject({ codigo: "CODIGO_EXPIRADO" });
  });

  it("o Doctoralia demora a refletir: por 2 minutos o servidor trata como ocupado o que ele mesmo marcou", async () => {
    const a = nova();
    const r1 = await pedir(a, "confirmar_operacao", { codigo: (await pedir(a, "preparar_agendamento", marcar, "agente-a")).codigo }, "agente-a");
    // Simula o atraso: o Doctoralia ainda responde que 09:00 está livre.
    a.horarioLivre = async () => true;
    a.horariosLivres = async () => [
      { agendaId: 1, inicio: "2026-12-21T09:00:00", fim: "2026-12-21T09:30:00" },
      { agendaId: 1, inicio: "2026-12-21T10:00:00", fim: "2026-12-21T10:30:00" },
    ];
    await expect(pedir(a, "preparar_agendamento", marcar, "agente-b")).rejects.toMatchObject({ codigo: "HORARIO_OCUPADO" });
    const busca = { agenda_id: 1, servico_id: 5, de: "2026-12-21", ate: "2026-12-21" };
    expect((await pedir(a, "buscar_horarios_livres", busca, "agente-b", 1)).horarios.map((h: any) => h.inicio)).toEqual(["2026-12-21T10:00:00"]);
    // Remarcar a própria consulta para um horário que encosta no dela não é barrado pela reserva dela mesma.
    const p = await pedir(a, "preparar_remarcacao", { consulta_id: r1.consulta_id, novo_inicio: "2026-12-21T09:15" }, "agente-a");
    expect(p.codigo).toBeTruthy();
    // Passados os 2 minutos, volta a valer só o que o Doctoralia responde.
    const depois = new Date(agora.getTime() + 2 * 60_000 + 1);
    expect((await pedir(a, "buscar_horarios_livres", busca, "agente-b", 1, depois)).horarios).toHaveLength(2);
  });

  it("código de outra credencial, inexistente ou vencido → CODIGO_EXPIRADO", async () => {
    const a = nova();
    const p = await pedir(a, "preparar_agendamento", marcar, "agente-a");
    await expect(pedir(a, "confirmar_operacao", { codigo: p.codigo }, "agente-b")).rejects.toMatchObject({ codigo: "CODIGO_EXPIRADO" });
    await expect(pedir(a, "confirmar_operacao", { codigo: "ZZZZZZZZ" }, "agente-a")).rejects.toMatchObject({ codigo: "CODIGO_EXPIRADO" });
    const depois = new Date(agora.getTime() + 5 * 60_000 + 1);
    await expect(pedir(a, "confirmar_operacao", { codigo: p.codigo }, "agente-a", 3, depois)).rejects.toMatchObject({ codigo: "CODIGO_EXPIRADO" });
    expect(a.chamadas).not.toContain("criarConsulta");
  });

  it("entrada inválida: passado, formato errado, paciente ou serviço inexistente", async () => {
    const a = nova();
    await expect(pedir(a, "preparar_agendamento", { ...marcar, inicio: "2026-12-18T09:00" })).rejects.toMatchObject({ codigo: "ENTRADA_INVALIDA" });
    await expect(pedir(a, "preparar_agendamento", { ...marcar, inicio: "21/12/2026 09:00" })).rejects.toMatchObject({ codigo: "ENTRADA_INVALIDA" });
    await expect(pedir(a, "preparar_agendamento", { ...marcar, paciente_id: 99 })).rejects.toMatchObject({ codigo: "NAO_ENCONTRADO" });
    await expect(pedir(a, "preparar_agendamento", { ...marcar, servico_id: 99 })).rejects.toMatchObject({ codigo: "NAO_ENCONTRADO" });
    await expect(pedir(a, "preparar_agendamento", { ...marcar, agenda_id: 99 })).rejects.toMatchObject({ codigo: "NAO_ENCONTRADO" });
  });

  it("paciente novo: nada é cadastrado ao preparar; ao confirmar, cadastra e marca para ele", async () => {
    const a = nova();
    const { paciente_id: _, ...semId } = marcar;
    const p = await pedir(a, "preparar_agendamento", { ...semId, paciente_novo: { nome: "  Maria   da Silva ", telefone: "+55 21 98888-7777" } });
    expect(p.resumo).toContain("Maria da Silva, PACIENTE NOVO que será cadastrado com o telefone (21) 98888-7777");
    expect(a.chamadas).not.toContain("criarPaciente");
    const r = await pedir(a, "confirmar_operacao", { codigo: p.codigo });
    expect(await a.lerPaciente(r.paciente_id_novo)).toEqual({ id: r.paciente_id_novo, nome: "Maria da Silva", telefone: "(21) 98888-7777" });
    expect((await a.lerConsulta(r.consulta_id)).pacienteId).toBe(r.paciente_id_novo);
    expect(a.chamadas.filter((c) => c === "criarPaciente")).toHaveLength(1);
  });

  it("paciente novo: mesmo nome e telefone de um cadastro → recusa e aponta o paciente_id; só o telefone igual → avisa no resumo", async () => {
    const a = nova();
    const { paciente_id: _, ...semId } = marcar;
    await expect(
      pedir(a, "preparar_agendamento", { ...semId, paciente_novo: { nome: "PACIENTE teste um", telefone: "(21) 99999-0000" } }),
    ).rejects.toMatchObject({ codigo: "ENTRADA_INVALIDA", message: expect.stringContaining("paciente_id 7") });
    const p = await pedir(a, "preparar_agendamento", { ...semId, paciente_novo: { nome: "Filho Teste", telefone: "21999990000" } });
    expect(p.resumo).toContain("já há 1 cadastro(s) de outro nome com este telefone");
  });

  it("paciente: exige paciente_id ou paciente_novo, nunca os dois nem nenhum; valida nome e telefone", async () => {
    const a = nova();
    const { paciente_id: _, ...semId } = marcar;
    const novo = { nome: "Maria da Silva", telefone: "21988887777" };
    await expect(pedir(a, "preparar_agendamento", semId)).rejects.toMatchObject({ codigo: "ENTRADA_INVALIDA" });
    await expect(pedir(a, "preparar_agendamento", { ...marcar, paciente_novo: novo })).rejects.toMatchObject({ codigo: "ENTRADA_INVALIDA" });
    await expect(pedir(a, "preparar_agendamento", { ...semId, paciente_novo: { ...novo, nome: "Maria" } })).rejects.toMatchObject({ codigo: "ENTRADA_INVALIDA" });
    await expect(pedir(a, "preparar_agendamento", { ...semId, paciente_novo: { ...novo, telefone: "98888-7777" } })).rejects.toMatchObject({ codigo: "ENTRADA_INVALIDA" });
    expect(a.chamadas).not.toContain("criarPaciente");
  });

  it("remarcar: confere o novo horário, move e lê de volta", async () => {
    const a = nova();
    const m = await pedir(a, "confirmar_operacao", { codigo: (await pedir(a, "preparar_agendamento", marcar)).codigo });
    await expect(pedir(a, "preparar_remarcacao", { consulta_id: m.consulta_id, novo_inicio: "2026-12-21T11:00" })).rejects.toMatchObject({
      codigo: "HORARIO_OCUPADO",
    });
    const p = await pedir(a, "preparar_remarcacao", { consulta_id: m.consulta_id, novo_inicio: "2026-12-21T10:00" });
    expect(p.resumo).toContain("de segunda-feira, 21/12/2026 às 09:00 para segunda-feira, 21/12/2026 às 10:00");
    expect(a.chamadas).not.toContain("moverConsulta");
    const r = await pedir(a, "confirmar_operacao", { codigo: p.codigo });
    expect(r).toMatchObject({ operacao: "remarcacao", consulta_id: m.consulta_id, inicio: "2026-12-21T10:00:00" });
    expect((await a.lerConsulta(m.consulta_id)).inicio).toBe("2026-12-21T10:00:00");
  });

  it("cancelar: prepara, confirma e a consulta fica cancelada; cancelar de novo é recusado", async () => {
    const a = nova();
    const m = await pedir(a, "confirmar_operacao", { codigo: (await pedir(a, "preparar_agendamento", marcar)).codigo });
    const p = await pedir(a, "preparar_cancelamento", { consulta_id: m.consulta_id });
    expect(a.chamadas).not.toContain("cancelarConsulta");
    const r = await pedir(a, "confirmar_operacao", { codigo: p.codigo });
    expect(r).toMatchObject({ operacao: "cancelamento", consulta_id: m.consulta_id });
    expect((await a.lerConsulta(m.consulta_id)).cancelada).toBe(true);
    await expect(pedir(a, "preparar_cancelamento", { consulta_id: m.consulta_id })).rejects.toMatchObject({ codigo: "ENTRADA_INVALIDA" });
    await expect(pedir(a, "preparar_remarcacao", { consulta_id: m.consulta_id, novo_inicio: "2026-12-21T10:00" })).rejects.toMatchObject({
      codigo: "ENTRADA_INVALIDA",
    });
  });

  it("falha do Doctoralia ao gravar: o erro sobe e o código deixa de valer", async () => {
    const a = nova();
    const p = await pedir(a, "preparar_agendamento", marcar);
    const original = a.criarConsulta.bind(a);
    a.criarConsulta = async () => {
      throw Object.assign(new Error("fora"), { codigo: "DOCTORALIA_FORA" });
    };
    await expect(pedir(a, "confirmar_operacao", { codigo: p.codigo })).rejects.toMatchObject({ codigo: "DOCTORALIA_FORA" });
    a.criarConsulta = original;
    await expect(pedir(a, "confirmar_operacao", { codigo: p.codigo })).rejects.toMatchObject({ codigo: "CODIGO_EXPIRADO" });
    expect(gravou).toBe(0);
  });
});

describe("normalizarPacienteNovo", () => {
  it("separa nome e sobrenome e formata o telefone como o Doctoralia guarda", () => {
    expect(normalizarPacienteNovo({ nome: "Ana Maria Souza", telefone: "21 98888 7777" })).toEqual({ nome: "Ana", sobrenome: "Maria Souza", telefone: "(21) 98888-7777" });
    expect(normalizarPacienteNovo({ nome: "Ana Souza", telefone: "5521988887777" }).telefone).toBe("(21) 98888-7777");
    expect(normalizarPacienteNovo({ nome: "Ana Souza", telefone: "(21) 2555-1234" }).telefone).toBe("(21) 2555-1234");
    expect(() => normalizarPacienteNovo({ nome: "Ana Souza", telefone: "123" })).toThrow(/DDD/);
  });
});

describe("normalizarInicio", () => {
  it("aceita com e sem segundos e recusa datas impossíveis", () => {
    expect(normalizarInicio("2026-12-21T09:00", agora)).toBe("2026-12-21T09:00:00");
    expect(normalizarInicio(" 2026-12-21T09:00:00 ", agora)).toBe("2026-12-21T09:00:00");
    expect(() => normalizarInicio("2026-02-30T09:00", agora)).toThrow(/formato/);
    expect(() => normalizarInicio("2026-12-21T25:00", agora)).toThrow(/formato/);
    expect(() => normalizarInicio("2026-12-18T10:00", agora)).toThrow(/passado/);
  });
});

describe("adaptador de sessão: pedidos de escrita", () => {
  type Chamada = { metodo: string; caminho: string; opcoes?: { consulta?: Record<string, string>; corpo?: any } };
  const agendas = [
    { id: 1001, userFullName: "Dra. Teste", facilityId: 10, facilityName: "Unidade Teste", notifyPatients: true, notifyPatientsAdminBookings: true, notifyPatientsReview: false, suggestNextBookingOnline: false, readOnly: false },
  ];
  const servicos = [{ id: 501, globalId: "g-501", name: "Consulta Teste", duration: 30, price: 350, isDefault: true, isFeatured: false, insuranceId: null, insuranceName: null, selfPayer: null, priceFrom: false }];
  const edicao = { id: 77, startDateTime: "2026-12-21T09:00:00", status: 0, schedule: { id: 1001 }, patient: { id: 7, firstName: "Paciente", lastName: "Teste Um" }, services: [{ id: 501, name: "Consulta Teste", duration: 30 }] };

  function falso(extra: (c: Chamada) => unknown = () => undefined) {
    const chamadas: Chamada[] = [];
    const nav: Navegador = {
      async pedir(metodo, caminho, opcoes) {
        const c = { metodo, caminho, opcoes };
        chamadas.push(c);
        const r = extra(c);
        if (r !== undefined) return r;
        if (caminho === "/api/schedules/for-booking") return agendas;
        if (caminho.endsWith("/services")) return servicos;
        if (caminho.endsWith("/for-edition")) return edicao;
        return {};
      },
      async fechar() {},
    };
    return { nav, chamadas };
  }
  const relogio = () => agora;

  it("criarConsulta: POST /api/v3/appointments com o corpo que a tela manda e avisos da agenda", async () => {
    const { nav, chamadas } = falso((c) => (c.metodo === "POST" ? 281305229 : undefined));
    const r = await criarAgendaSessao(nav, relogio).criarConsulta({ agendaId: 1001, servicoId: 501, pacienteId: 7, inicio: "2026-12-21T09:00:00" });
    expect(r).toEqual({ id: 281305229 });
    const post = chamadas.find((c) => c.metodo === "POST")!;
    expect(post.caminho).toBe("/api/v3/appointments");
    expect(post.opcoes!.corpo).toMatchObject({
      patientId: 7,
      scheduleId: 1001,
      startDateTime: "2026-12-21T09:00:00",
      roomId: null,
      recurrentSettings: null,
      insuranceId: null,
      waitingList: { enabled: false, settings: null },
      notifications: { notifyAdminBooking: true, notifyPatient: true, notifyPatientReview: false, notifyCheckIn: false, onlinePaymentType: null },
      services: [{ id: 501, duration: 30, name: "Consulta Teste", price: 350, hasVoucher: false, globalId: "g-501" }],
    });
  });

  it("criarConsulta: serviço de outra agenda → NAO_ENCONTRADO, sem POST; agenda somente leitura → SEM_PERMISSAO", async () => {
    const um = falso();
    await expect(criarAgendaSessao(um.nav, relogio).criarConsulta({ agendaId: 1001, servicoId: 999, pacienteId: 7, inicio: "2026-12-21T09:00:00" })).rejects.toMatchObject({ codigo: "NAO_ENCONTRADO" });
    expect(um.chamadas.some((c) => c.metodo !== "GET")).toBe(false);
    const dois = falso((c) => (c.caminho === "/api/schedules/for-booking" ? [{ ...agendas[0], readOnly: true }] : undefined));
    await expect(criarAgendaSessao(dois.nav, relogio).criarConsulta({ agendaId: 1001, servicoId: 501, pacienteId: 7, inicio: "2026-12-21T09:00:00" })).rejects.toMatchObject({ codigo: "SEM_PERMISSAO" });
    expect(dois.chamadas.some((c) => c.metodo !== "GET")).toBe(false);
  });

  it("criarConsulta: resposta que não é um id → DOCTORALIA_FORA", async () => {
    const { nav } = falso((c) => (c.metodo === "POST" ? { erro: "x" } : undefined));
    await expect(criarAgendaSessao(nav, relogio).criarConsulta({ agendaId: 1001, servicoId: 501, pacienteId: 7, inicio: "2026-12-21T09:00:00" })).rejects.toMatchObject({ codigo: "DOCTORALIA_FORA" });
  });

  it("moverConsulta: PATCH /api/v1/appointments/{id}/move com os parâmetros na URL", async () => {
    const { nav, chamadas } = falso();
    await criarAgendaSessao(nav, relogio).moverConsulta({ id: 77, agendaId: 1001, inicio: "2026-12-21T10:00:00" });
    const patch = chamadas.find((c) => c.metodo === "PATCH")!;
    expect(patch.caminho).toBe("/api/v1/appointments/77/move");
    expect(patch.opcoes).toEqual({ corpo: {}, consulta: { scheduleId: "1001", startDateTime: "2026-12-21T10:00:00", notifyPatient: "true", sendAdvanceAppointment: "false" } });
  });

  it("cancelarConsulta: PATCH /api/appointments/{id}/cancel; succeed:false → DOCTORALIA_FORA", async () => {
    const ok = falso((c) => (c.metodo === "PATCH" ? { succeed: true, errors: null } : undefined));
    await criarAgendaSessao(ok.nav, relogio).cancelarConsulta({ id: 77 });
    expect(ok.chamadas[0]).toEqual({ metodo: "PATCH", caminho: "/api/appointments/77/cancel", opcoes: { corpo: { comments: "", reason: 0, sendAdvanceAppointment: false }, consulta: { notifyPatient: "true" } } });
    const ruim = falso((c) => (c.metodo === "PATCH" ? { succeed: false } : undefined));
    await expect(criarAgendaSessao(ruim.nav, relogio).cancelarConsulta({ id: 77 })).rejects.toMatchObject({ codigo: "DOCTORALIA_FORA" });
  });

  it("lerConsulta: GET for-edition; status 1, 2 e 7 são cancelada", async () => {
    const { nav, chamadas } = falso();
    expect(await criarAgendaSessao(nav, relogio).lerConsulta(77)).toEqual({
      id: 77, agendaId: 1001, inicio: "2026-12-21T09:00:00", duracaoMin: 30, pacienteId: 7, pacienteNome: "Paciente Teste Um", servicoId: 501, servicoNome: "Consulta Teste", status: 0, cancelada: false,
    });
    expect(chamadas[0]).toMatchObject({ metodo: "GET", caminho: "/api/appointments/77/for-edition" });
    for (const status of [1, 2, 7]) expect(mapearConsultaLida({ ...edicao, status }).cancelada).toBe(true);
    for (const status of [0, 3, 4, 5, 6]) expect(mapearConsultaLida({ ...edicao, status }).cancelada).toBe(false);
  });

  it("horarioLivre: só é livre o início em que o serviço cabe inteiro", async () => {
    const grade = { days: [{ date: "2026-12-21", freeSlots: [{ scheduleId: 1001, slots: [
      { start: "2026-12-21T09:00:00", end: "2026-12-21T09:20:00", isBusy: false },
      { start: "2026-12-21T09:20:00", end: "2026-12-21T09:40:00", isBusy: false },
      { start: "2026-12-21T09:40:00", end: "2026-12-21T10:00:00", isBusy: true },
    ] }] }] };
    const { nav } = falso((c) => (c.caminho.endsWith("/slots") ? grade : undefined));
    const ag = criarAgendaSessao(nav, relogio);
    expect(await ag.horarioLivre({ agendaId: 1001, servicoId: 501, inicio: "2026-12-21T09:00:00" })).toBe(true);
    expect(await ag.horarioLivre({ agendaId: 1001, servicoId: 501, inicio: "2026-12-21T09:20:00" })).toBe(false);
    expect(await ag.horarioLivre({ agendaId: 1001, servicoId: 501, inicio: "2026-12-21T09:10:00" })).toBe(false);
  });

  it("criarPaciente: POST /api/patients na unidade da agenda, com o dono dos pacientes dela", async () => {
    const comDono = [{ ...agendas[0], patientOwnerId: 286762 }];
    const { nav, chamadas } = falso((c) => (c.caminho === "/api/schedules/for-booking" ? comDono : c.metodo === "POST" ? 142328714 : undefined));
    const r = await criarAgendaSessao(nav, relogio).criarPaciente({ agendaId: 1001, nome: "Maria", sobrenome: "da Silva", telefone: "(21) 98888-7777" });
    expect(r).toEqual({ id: 142328714 });
    const post = chamadas.find((c) => c.metodo === "POST")!;
    expect(post.caminho).toBe("/api/patients");
    expect(post.opcoes!.corpo).toMatchObject({ firstName: "Maria", lastName: "da Silva", phone: "(21) 98888-7777", email: "", facilityId: 10, scheduleId: 1001, ownerId: 286762, userId: 286762, sendSms: true, isPublic: false, createdFrom: null });
  });

  it("corpoCriarPaciente: agenda sem dono de pacientes → DOCTORALIA_FORA, em vez de mandar um cadastro torto", () => {
    expect(() => corpoCriarPaciente({ id: 1001, unidadeId: 10, donoDosPacientesId: null, somenteLeitura: false, avisarPaciente: false, avisarMarcacao: false, avisarAvaliacao: false, sugerirProxima: false }, { nome: "A", sobrenome: "B", telefone: "(21) 98888-7777" })).toThrow();
  });

  it("corpoCriarConsulta não inventa campos de convênio nem de sala", () => {
    const corpo = corpoCriarConsulta(servicos, { id: 1001, unidadeId: 10, donoDosPacientesId: 1, somenteLeitura: false, avisarPaciente: false, avisarMarcacao: false, avisarAvaliacao: false, sugerirProxima: false }, { servicoId: 501, pacienteId: 7, inicio: "2026-12-21T09:00:00" }) as any;
    expect(corpo.notifications.notifyPatient).toBe(false);
    expect(corpo).toMatchObject({ voucherId: null, voucherTypeId: null, insurancePlanId: null, insuranceCardNumber: "", paymentMethodId: null, communicationChannelId: null });
  });
});
