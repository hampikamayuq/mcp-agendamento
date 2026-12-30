import { beforeEach, describe, expect, it } from "vitest";
import { criarAgendaFalsa, type AgendaFalsa } from "../src/agenda/falso.js";
import { criarAgendaSessao } from "../src/agenda/sessao/adaptador.js";
import { corpoCriarPaciente } from "../src/agenda/sessao/mapear.js";
import type { Navegador } from "../src/agenda/sessao/navegador.js";
import { ErroAgenda } from "../src/agenda/tipos.js";
import { configurarEscrita, normalizarPacienteNovo } from "../src/escrita.js";
import { executarOperacao, operacoesPara } from "../src/operacoes.js";

// Todos os números e nomes aqui são fictícios.
const agora = new Date("2026-12-18T10:00:00-03:00");
const agendaCrua = { id: 1001, unidadeId: 10, donoDosPacientesId: 1, somenteLeitura: false, avisarPaciente: false, avisarMarcacao: false, avisarAvaliacao: false, sugerirProxima: false };

function nova(): AgendaFalsa {
  return criarAgendaFalsa({
    profissionais: [{ agendaId: 1, nome: "Dra. Teste", especialidade: null, unidade: "Unidade Teste", unidadeId: 10, teleconsulta: false }],
    servicos: { 1: [{ id: 5, nome: "Consulta Teste", duracaoMin: 30, preco: null }] },
    horarios: [{ agendaId: 1, inicio: "2026-12-21T09:00:00", fim: "2026-12-21T09:30:00" }],
    pacientes: [
      { id: 7, nome: "Paciente Teste Um", telefone: "(21) 99999-0000" },
      { id: 8, nome: "Jane Test", telefone: "+12025550123" },
    ],
  });
}

const pedir = (a: AgendaFalsa, nome: string, entrada: unknown, nivel: 1 | 2 | 3 = 3) =>
  executarOperacao(nome, nivel, entrada, a, agora, "agente") as Promise<any>;
const base = { agenda_id: 1, servico_id: 5, inicio: "2026-12-21T09:00" };
const telefoneDe = (telefone: string) => normalizarPacienteNovo({ nome: "Ana Souza", telefone }).telefone;

beforeEach(() => configurarEscrita({ ligada: true }));

describe("telefone estrangeiro no cadastro novo", () => {
  it("com + e código do país, guarda como o Doctoralia: + e só dígitos", () => {
    expect(telefoneDe("+1 (202) 555-0123")).toBe("+12025550123");
    expect(telefoneDe(" +351 912 345 678 ")).toBe("+351912345678");
  });

  it("+55 continua sendo telefone brasileiro", () => {
    expect(telefoneDe("+55 21 98888-7777")).toBe("(21) 98888-7777");
    expect(() => telefoneDe("+55 98888-7777")).toThrow(/DDD/);
  });

  it("com + mas curto ou longo demais, recusa", () => {
    for (const t of ["+12", "+1234567", "+1234567890123456", "+0123456789"]) expect(() => telefoneDe(t)).toThrow(/código do país/);
  });

  it("11 dígitos sem + que não são celular brasileiro são recusados, em vez de virar um DDD errado", () => {
    expect(() => telefoneDe("12025550123")).toThrow(/\+ e o código do país/);
  });

  it("marca e cadastra com o número estrangeiro", async () => {
    const a = nova();
    const p = await pedir(a, "preparar_agendamento", { ...base, paciente_novo: { nome: "John Test", telefone: "+1 202 555 0188" } });
    expect(p.resumo).toContain("com o telefone +12025550188");
    const r = await pedir(a, "confirmar_operacao", { codigo: p.codigo });
    expect((await a.lerPaciente(r.paciente_id_novo)).telefone).toBe("+12025550188");
    expect(r.resumo).not.toContain("Atenção");
  });

  it("mesmo nome e número estrangeiro de um cadastro → recusa", async () => {
    await expect(pedir(nova(), "preparar_agendamento", { ...base, paciente_novo: { nome: "Jane Test", telefone: "+1 202 555 0123" } })).rejects.toMatchObject({ codigo: "ENTRADA_INVALIDA" });
  });

  it("se o Doctoralia guardar o número de outro jeito, o resumo final avisa", async () => {
    const a = nova();
    const ler = a.lerPaciente.bind(a);
    a.lerPaciente = async (id) => ({ ...(await ler(id)), telefone: "(12) 02555-0188" });
    const p = await pedir(a, "preparar_agendamento", { ...base, paciente_novo: { nome: "John Test", telefone: "+12025550188" } });
    const r = await pedir(a, "confirmar_operacao", { codigo: p.codigo });
    expect(r.resumo).toContain("Atenção: confira o telefone");
  });
});

describe("cadastro novo só com e-mail", () => {
  const soEmail = { nome: "John Test", email: "john@example.com" };

  it("sem telefone mas com e-mail: prepara, avisa no resumo e cadastra sem número", async () => {
    const a = nova();
    const p = await pedir(a, "preparar_agendamento", { ...base, paciente_novo: soEmail });
    expect(p.resumo).toContain("SEM telefone");
    expect(p.resumo).toContain("john@example.com");
    await pedir(a, "confirmar_operacao", { codigo: p.codigo });
    expect(a.cadastros).toEqual([{ agendaId: 1, nome: "John", sobrenome: "Test", telefone: "", email: "john@example.com" }]);
  });

  it("sem telefone e sem e-mail: recusa", async () => {
    await expect(pedir(nova(), "preparar_agendamento", { ...base, paciente_novo: { nome: "John Test" } })).rejects.toThrow(/telefone ou o e-mail/);
  });

  it("sem telefone, um cadastro com o mesmo nome aparece no resumo", async () => {
    const p = await pedir(nova(), "preparar_agendamento", { ...base, paciente_novo: { nome: "jane test", email: "jane@example.com" } });
    expect(p.resumo).toContain("paciente_id 8");
  });

  it("se o Doctoralia não aceitar o cadastro sem telefone, o erro diz o que fazer", async () => {
    const a = nova();
    a.criarPaciente = async () => {
      throw new ErroAgenda("DOCTORALIA_FORA", "o Doctoralia não respondeu");
    };
    const p = await pedir(a, "preparar_agendamento", { ...base, paciente_novo: soEmail });
    await expect(pedir(a, "confirmar_operacao", { codigo: p.codigo })).rejects.toThrow(/sem telefone.*buscar_paciente/);
    expect(a.chamadas).not.toContain("criarConsulta");
  });

  it("sem telefone, o Doctoralia não é mandado enviar SMS", () => {
    const corpo = corpoCriarPaciente(agendaCrua, { nome: "John", sobrenome: "Test", telefone: "", email: "john@example.com" }) as any;
    expect(corpo).toMatchObject({ phone: "", sendSms: false, sendEmail: true });
  });
});

describe("trocar o telefone de um cadastro", () => {
  const troca = { paciente_id: 7, telefone: "+1 202 555 0199" };

  it("é escrita de nível 3: some com a escrita desligada", async () => {
    expect(operacoesPara(3).map((o) => o.nome)).toContain("preparar_troca_de_telefone");
    await expect(pedir(nova(), "preparar_troca_de_telefone", troca, 2)).rejects.toMatchObject({ codigo: "SEM_PERMISSAO" });
    configurarEscrita({ ligada: false });
    expect(operacoesPara(3).map((o) => o.nome)).not.toContain("preparar_troca_de_telefone");
  });

  it("preparar não altera nada; confirmar troca e lê de volta", async () => {
    const a = nova();
    const p = await pedir(a, "preparar_troca_de_telefone", troca);
    expect(p.resumo).toContain("Paciente Teste Um");
    expect(p.resumo).toContain("de (21) 99999-0000 para +12025550199");
    expect(a.chamadas).not.toContain("trocarTelefone");
    const r = await pedir(a, "confirmar_operacao", { codigo: p.codigo });
    expect(r).toMatchObject({ operacao: "troca_de_telefone", paciente_id: 7, inicio: null });
    expect((await a.lerPaciente(7)).telefone).toBe("+12025550199");
  });

  it("recusa número igual ao atual, paciente inexistente e número ruim", async () => {
    await expect(pedir(nova(), "preparar_troca_de_telefone", { paciente_id: 7, telefone: "21 99999-0000" })).rejects.toThrow(/já tem este telefone/);
    await expect(pedir(nova(), "preparar_troca_de_telefone", { paciente_id: 99, telefone: "+12025550199" })).rejects.toMatchObject({ codigo: "NAO_ENCONTRADO" });
    await expect(pedir(nova(), "preparar_troca_de_telefone", { paciente_id: 7, telefone: "123" })).rejects.toMatchObject({ codigo: "ENTRADA_INVALIDA" });
  });

  it("se a leitura de conferência não bater, é erro", async () => {
    const a = nova();
    a.trocarTelefone = async () => {};
    const p = await pedir(a, "preparar_troca_de_telefone", troca);
    await expect(pedir(a, "confirmar_operacao", { codigo: p.codigo })).rejects.toThrow(/Confira a ficha/);
  });

  it("no Doctoralia: lê a ficha e devolve inteira por PATCH, só com o telefone trocado", async () => {
    const chamadas: { metodo: string; caminho: string; corpo?: unknown }[] = [];
    const nav: Navegador = {
      async pedir(metodo, caminho, opcoes) {
        chamadas.push({ metodo, caminho, corpo: opcoes?.corpo });
        return metodo === "GET" ? { id: 7, firstName: "Paciente", phone: "(21) 99999-0000", country: "BR", observations: "manter" } : null;
      },
      async fechar() {},
    };
    await criarAgendaSessao(nav, () => agora).trocarTelefone({ id: 7, telefone: "+12025550199" });
    expect(chamadas.map((c) => `${c.metodo} ${c.caminho}`)).toEqual(["GET /api/patients/7", "PATCH /api/patients/7"]);
    expect(chamadas[1]!.corpo).toEqual({ id: 7, firstName: "Paciente", phone: "+12025550199", country: "BR", observations: "manter" });
  });
});
