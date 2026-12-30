import { randomBytes } from "node:crypto";
import { type DadosExtrasPaciente, ErroAgenda, type Agenda, type HorarioLivre } from "./agenda/tipos.js";

/**
 * Escrita em duas etapas: preparar (valida, não altera nada, devolve resumo + código) e confirmar (executa).
 * As duas etapas evitam erro e duplicidade; NÃO provam que uma pessoa aprovou.
 * Os códigos vivem em memória: reiniciar o servidor invalida os pendentes (o agente prepara de novo).
 */

const VALIDADE_MS = 5 * 60_000;
/** Resultado guardado depois de confirmar, para o mesmo código devolver a mesma resposta sem duplicar. */
const MEMORIA_RESULTADO_MS = 60 * 60_000;
const ALFABETO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sem 0/O e 1/I

type Pendente =
  | { tipo: "agendamento"; agendaId: number; servicoId: number; paciente: number | PacienteNovo; inicio: string; duracaoMin: number }
  | { tipo: "remarcacao"; consultaId: number; agendaId: number; servicoId: number; inicio: string; duracaoMin: number }
  | { tipo: "cancelamento"; consultaId: number }
  | { tipo: "troca_de_telefone"; pacienteId: number; telefone: string };

type PacienteNovo = { nome: string; sobrenome: string; telefone: string } & DadosExtrasPaciente;

/** Como o paciente novo chega na operação: nome obrigatório, telefone ou e-mail, o resto opcional. */
export interface EntradaPacienteNovo {
  nome: string;
  telefone?: string | undefined;
  cpf?: string | undefined;
  passaporte?: string | undefined;
  data_nascimento?: string | undefined;
  sexo?: string | undefined;
  email?: string | undefined;
  cep?: string | undefined;
  rua?: string | undefined;
  numero?: string | undefined;
  bairro?: string | undefined;
  cidade?: string | undefined;
  estado?: string | undefined;
}

export interface ResultadoEscrita {
  operacao: Pendente["tipo"];
  /** Ausente na troca de telefone. */
  consulta_id?: number;
  /** Presente na troca de telefone. */
  paciente_id?: number;
  inicio: string | null;
  /** Presente quando a confirmação cadastrou um paciente novo. */
  paciente_id_novo?: number;
  resumo: string;
}

interface Registro {
  quem: string;
  expira: number;
  op: Pendente;
  resumo: string;
  resultado?: ResultadoEscrita;
  executando?: Promise<ResultadoEscrita>;
}

export interface Preparado {
  resumo: string;
  codigo: string;
  validade_segundos: number;
}

let ligada = false;
let aoGravar: () => void = () => {};
const registros = new Map<string, Registro>();

/**
 * O Doctoralia leva alguns segundos para marcar como ocupado um horário recém-gravado (visto em 2026-12-19).
 * Nesse intervalo o servidor lembra o que ele mesmo gravou e trata o horário como ocupado, para dois agentes
 * não marcarem o mesmo horário um atrás do outro.
 */
const RESERVA_MS = 2 * 60_000;
interface Reserva {
  agendaId: number;
  inicio: string;
  fim: string;
  ate: number;
  consultaId: number;
}
let reservas: Reserva[] = [];

const somar = (local: string, min: number) => new Date(Date.parse(`${local}Z`) + min * 60000).toISOString().slice(0, 19);

function reservar(agendaId: number, inicio: string, duracaoMin: number, consultaId: number, agoraMs: number): void {
  reservas = reservas.filter((r) => r.ate > agoraMs && r.consultaId !== consultaId);
  reservas.push({ agendaId, inicio, fim: somar(inicio, duracaoMin), ate: agoraMs + RESERVA_MS, consultaId });
}

function reservado(agendaId: number, inicio: string, fim: string, agoraMs: number, ignorarConsulta?: number): boolean {
  return reservas.some(
    (r) => r.ate > agoraMs && r.agendaId === agendaId && r.consultaId !== ignorarConsulta && inicio < r.fim && fim > r.inicio,
  );
}

/** Tira dos horários livres o que este servidor acabou de marcar e o Doctoralia ainda não refletiu. */
export function semRecemMarcados(horarios: HorarioLivre[], agora: Date): HorarioLivre[] {
  const ms = agora.getTime();
  return horarios.filter((h) => !reservado(h.agendaId, h.inicio, h.fim, ms));
}

export function configurarEscrita(opcoes: { ligada: boolean; aoGravar?: () => void }): void {
  ligada = opcoes.ligada;
  aoGravar = opcoes.aoGravar ?? (() => {});
  registros.clear();
  reservas = [];
}

export function escritaLigada(): boolean {
  return ligada;
}

function novoCodigo(): string {
  const bytes = randomBytes(8);
  let s = "";
  for (const b of bytes) s += ALFABETO[b % ALFABETO.length];
  return s;
}

function limpar(agoraMs: number): void {
  for (const [codigo, r] of registros) {
    if (r.executando) continue;
    const limite = r.resultado ? r.expira + MEMORIA_RESULTADO_MS : r.expira;
    if (agoraMs > limite) registros.delete(codigo);
  }
}

function guardar(quem: string, op: Pendente, resumo: string, agora: Date): Preparado {
  limpar(agora.getTime());
  const codigo = novoCodigo();
  registros.set(codigo, { quem, expira: agora.getTime() + VALIDADE_MS, op, resumo });
  return { resumo, codigo, validade_segundos: VALIDADE_MS / 1000 };
}

/** Hora local de São Paulo de `d`, como AAAA-MM-DDTHH:MM:SS. */
function relogioSaoPaulo(d: Date): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(d);
  const p = (t: string) => partes.find((x) => x.type === t)!.value;
  return `${p("year")}-${p("month")}-${p("day")}T${p("hour")}:${p("minute")}:${p("second")}`;
}

/** Aceita AAAA-MM-DDTHH:MM ou AAAA-MM-DDTHH:MM:SS (hora local da clínica) e devolve com segundos. */
export function normalizarInicio(valor: string, agora: Date): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(valor.trim());
  const invalido = () =>
    new ErroAgenda("ENTRADA_INVALIDA", "O horário deve estar no formato AAAA-MM-DDTHH:MM (hora local da clínica).");
  if (!m) throw invalido();
  const inicio = `${m[1]}T${m[2]}:${m[3]}:${m[4] ?? "00"}`;
  const ms = Date.parse(`${inicio}Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 19) !== inicio) throw invalido();
  if (inicio <= relogioSaoPaulo(agora)) throw new ErroAgenda("ENTRADA_INVALIDA", "O horário não pode estar no passado.");
  return inicio;
}

function quando(inicio: string): string {
  const d = new Date(`${inicio}Z`);
  const dia = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
  return `${dia} às ${inicio.slice(11, 16)}`;
}

const semAcento = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
const soDigitos = (s: string) => s.replace(/\D/g, "");

const UFS = new Set("AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" "));
const invalido = (msg: string) => new ErroAgenda("ENTRADA_INVALIDA", msg);

/** CPF com os dois dígitos verificadores certos (e não 11 dígitos iguais). */
export function cpfValido(d: string): boolean {
  if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
  const digito = (n: number) => {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += Number(d[i]) * (n + 1 - i);
    return ((soma * 10) % 11) % 10;
  };
  return digito(9) === Number(d[9]) && digito(10) === Number(d[10]);
}

/** AAAA-MM-DD ou DD/MM/AAAA → AAAA-MM-DD; data real, de 1900 até hoje. */
function normalizarNascimento(texto: string, agora: Date): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(texto) ?? /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(texto);
  const erro = invalido("A data de nascimento deve ser AAAA-MM-DD ou DD/MM/AAAA, uma data real e não futura.");
  if (!m) throw erro;
  const [a, me, di] = texto.includes("-") ? [m[1]!, m[2]!, m[3]!] : [m[3]!, m[2]!, m[1]!];
  const iso = `${a}-${me}-${di}`;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) throw erro;
  // "hoje" em Brasília (UTC-3, sem horário de verão)
  const hoje = new Date(agora.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
  if (iso > hoje || iso < "1900-01-01") throw erro;
  return iso;
}

const SEXOS: Record<string, "feminino" | "masculino" | "outro"> = {
  f: "feminino", feminino: "feminino", mulher: "feminino",
  m: "masculino", masculino: "masculino", homem: "masculino",
  o: "outro", outro: "outro",
};

function normalizarExtras(e: EntradaPacienteNovo, agora: Date): DadosExtrasPaciente {
  const x: DadosExtrasPaciente = {};
  const texto = (v: string | undefined, max: number, campo: string) => {
    const t = v?.replace(/\s+/g, " ").trim();
    if (!t) return undefined;
    if (t.length > max) throw invalido(`O campo '${campo}' do paciente novo é longo demais (máximo ${max} caracteres).`);
    return t;
  };
  const cpf = texto(e.cpf, 20, "cpf");
  const passaporte = texto(e.passaporte, 20, "passaporte");
  if (cpf && passaporte) throw invalido("Informe CPF ou passaporte do paciente novo, não os dois.");
  if (cpf) {
    if (!cpfValido(soDigitos(cpf))) throw invalido("O CPF do paciente novo não é válido. Confira os 11 dígitos.");
    x.cpf = soDigitos(cpf);
  }
  if (passaporte) {
    const p = passaporte.replace(/[\s.-]/g, "").toUpperCase();
    if (!/^[A-Z0-9]{5,15}$/.test(p)) throw invalido("O passaporte do paciente novo deve ter de 5 a 15 letras e números.");
    x.passaporte = p;
  }
  const nasc = texto(e.data_nascimento, 10, "data_nascimento");
  if (nasc) x.nascimento = normalizarNascimento(nasc, agora);
  const sexo = texto(e.sexo, 20, "sexo");
  if (sexo) {
    const s = SEXOS[semAcento(sexo)];
    if (!s) throw invalido("O sexo do paciente novo deve ser 'feminino', 'masculino' ou 'outro'.");
    x.sexo = s;
  }
  const email = texto(e.email, 120, "email");
  if (email) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalido("O e-mail do paciente novo não é válido.");
    x.email = email.toLowerCase();
  }
  const cep = texto(e.cep, 12, "cep");
  if (cep) {
    if (!/^\d{5}-?\d{3}$/.test(cep.replace(/[\s.]/g, ""))) throw invalido("O CEP do paciente novo deve ter 8 dígitos.");
    x.cep = soDigitos(cep);
  }
  const rua = texto(e.rua, 120, "rua");
  if (rua) x.rua = rua;
  const numero = texto(e.numero, 30, "numero");
  if (numero) x.numero = numero;
  const bairro = texto(e.bairro, 80, "bairro");
  if (bairro) x.bairro = bairro;
  const cidade = texto(e.cidade, 80, "cidade");
  if (cidade) x.cidade = cidade;
  const estado = texto(e.estado, 2, "estado");
  if (estado) {
    if (!UFS.has(estado.toUpperCase())) throw invalido("O estado do paciente novo deve ser a sigla, por exemplo RJ.");
    x.estado = estado.toUpperCase();
  }
  return x;
}

const brData = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const brCpf = (d: string) => `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;

/** Os dados opcionais, por extenso, para a pessoa conferir no resumo antes de confirmar. */
function descreverExtras(x: DadosExtrasPaciente): string {
  const partes: string[] = [];
  if (x.cpf) partes.push(`CPF ${brCpf(x.cpf)}`);
  if (x.passaporte) partes.push(`passaporte ${x.passaporte}`);
  if (x.nascimento) partes.push(`nascimento ${brData(x.nascimento)}`);
  if (x.sexo) partes.push(`sexo ${x.sexo}`);
  if (x.email) partes.push(`e-mail ${x.email}`);
  const rua = [x.rua, x.numero].filter(Boolean).join(", ");
  const local = [x.cidade, x.estado].filter(Boolean).join("/");
  const cep = x.cep ? `CEP ${x.cep.slice(0, 5)}-${x.cep.slice(5)}` : "";
  const endereco = [rua, x.bairro, local, cep].filter(Boolean).join(" - ");
  if (endereco) partes.push(`endereço ${endereco}`);
  return partes.length ? `; ${partes.join("; ")}` : "";
}

/**
 * Telefone → como o Doctoralia guarda. Brasileiro: (21) 99999-0000. Estrangeiro: só com "+" e código do país,
 * guardado como + e os dígitos (é o que a tela do Doctoralia grava). Sem o "+", o número é lido como brasileiro.
 */
export function normalizarTelefone(texto: string): string {
  let d = soDigitos(texto);
  const comMais = texto.trim().startsWith("+");
  if (comMais && !d.startsWith("55")) {
    if (d.length < 8 || d.length > 15 || d.startsWith("0")) {
      throw invalido("Telefone estrangeiro: escreva + , o código do país e o número (de 8 a 15 dígitos).");
    }
    return `+${d}`;
  }
  if (d.startsWith("55") && (comMais || d.length === 12 || d.length === 13)) d = d.slice(2);
  // Celular brasileiro tem 9 depois do DDD: 11 dígitos sem ele costumam ser um número estrangeiro sem o "+".
  if ((d.length !== 10 && d.length !== 11) || (d.length === 11 && d[2] !== "9")) {
    throw invalido("O telefone deve ter DDD e número (10 ou 11 dígitos). Se for estrangeiro, escreva com + e o código do país.");
  }
  const ddd = d.slice(0, 2);
  const numero = d.slice(2);
  return `(${ddd}) ${numero.slice(0, numero.length - 4)}-${numero.slice(-4)}`;
}

/** O que o Doctoralia guardou é o número pedido? Estrangeiro tem de voltar com o "+". */
function mesmoNumero(gravado: string | null, pedido: string): boolean {
  if (pedido.startsWith("+")) return (gravado ?? "").replace(/[^\d+]/g, "") === pedido;
  return soDigitos(gravado ?? "").endsWith(soDigitos(pedido));
}

/** Nome completo (nome e sobrenome) e telefone (ou e-mail); mais os opcionais. `telefone` "" = sem número. */
export function normalizarPacienteNovo(e: EntradaPacienteNovo, agora: Date = new Date()): PacienteNovo {
  const partes = e.nome.replace(/\s+/g, " ").trim().split(" ");
  if (partes.length < 2 || partes.some((x) => x.length < 2 && partes.length === 2)) {
    throw new ErroAgenda("ENTRADA_INVALIDA", "Para cadastrar um paciente novo, informe nome e sobrenome.");
  }
  const telefone = e.telefone?.trim() ? normalizarTelefone(e.telefone) : "";
  const extras = normalizarExtras(e, agora);
  if (!telefone && !extras.email) throw invalido("Informe o telefone ou o e-mail do paciente novo.");
  return { nome: partes[0]!, sobrenome: partes.slice(1).join(" "), telefone, ...extras };
}

const OCUPADO = "Este horário não está mais livre. Busque os horários livres de novo e prepare outra vez.";

export async function prepararAgendamento(
  agenda: Agenda,
  e: { agendaId: number; servicoId: number; pacienteId?: number; pacienteNovo?: EntradaPacienteNovo; inicio: string },
  quem: string,
  agora: Date,
): Promise<Preparado> {
  if ((e.pacienteId === undefined) === (e.pacienteNovo === undefined)) {
    throw new ErroAgenda("ENTRADA_INVALIDA", "Informe 'paciente_id' (paciente já cadastrado) ou 'paciente_novo' (nome e telefone), um dos dois.");
  }
  const inicio = normalizarInicio(e.inicio, agora);
  const profissional = (await agenda.listarProfissionais()).find((p) => p.agendaId === e.agendaId);
  if (!profissional) throw new ErroAgenda("NAO_ENCONTRADO", "Profissional (agenda_id) não encontrado.");
  const servico = (await agenda.listarServicos(e.agendaId)).find((s) => s.id === e.servicoId);
  if (!servico) throw new ErroAgenda("NAO_ENCONTRADO", "Serviço não encontrado para este profissional.");
  let paciente: number | PacienteNovo;
  let paraQuem: string;
  if (e.pacienteId !== undefined) {
    paciente = e.pacienteId;
    paraQuem = (await agenda.lerPaciente(e.pacienteId)).nome;
  } else {
    const novo = normalizarPacienteNovo(e.pacienteNovo!, agora);
    // Telefone repetido é comum (família). Só barra quando o nome também é o mesmo: aí é cadastro duplicado.
    const nomeCompleto = `${novo.nome} ${novo.sobrenome}`;
    const mesmoTelefone = novo.telefone
      ? (await agenda.buscarPaciente(soDigitos(novo.telefone))).filter((p) => soDigitos(p.telefone ?? "").endsWith(soDigitos(novo.telefone)))
      : [];
    // Sem telefone não há como saber se é a mesma pessoa: um nome igual só é avisado no resumo.
    const mesmoNome = novo.telefone
      ? []
      : (await agenda.buscarPaciente(nomeCompleto)).filter((p) => semAcento(p.nome) === semAcento(nomeCompleto));
    const igual = mesmoTelefone.find((p) => semAcento(p.nome) === semAcento(`${novo.nome} ${novo.sobrenome}`));
    if (igual) {
      throw new ErroAgenda("ENTRADA_INVALIDA", `Já existe um paciente com este nome e telefone (paciente_id ${igual.id}). Use 'paciente_id' em vez de cadastrar de novo.`);
    }
    if (novo.cpf) {
      // A busca do Doctoralia acha pelo CPF. Telefone com os mesmos 11 dígitos não conta.
      const mesmoCpf = (await agenda.buscarPaciente(novo.cpf)).find((p) => !soDigitos(p.telefone ?? "").endsWith(novo.cpf!));
      if (mesmoCpf) {
        throw new ErroAgenda("ENTRADA_INVALIDA", `Já existe um paciente com este CPF: ${mesmoCpf.nome} (paciente_id ${mesmoCpf.id}). Use 'paciente_id' em vez de cadastrar de novo.`);
      }
    }
    paciente = novo;
    paraQuem = `${nomeCompleto}, PACIENTE NOVO que será cadastrado ` +
      (novo.telefone ? `com o telefone ${novo.telefone}` : "SEM telefone, só com e-mail") +
      descreverExtras(novo) +
      (mesmoNome.length ? ` (atenção: já há cadastro com este nome, paciente_id ${mesmoNome.map((p) => p.id).join(", ")})` : "") +
      (mesmoTelefone.length ? ` (já há ${mesmoTelefone.length} cadastro(s) de outro nome com este telefone)` : "");
  }
  if (
    reservado(e.agendaId, inicio, somar(inicio, servico.duracaoMin), agora.getTime()) ||
    !(await agenda.horarioLivre({ agendaId: e.agendaId, servicoId: e.servicoId, inicio }))
  ) {
    throw new ErroAgenda("HORARIO_OCUPADO", OCUPADO);
  }
  const resumo = `Marcar ${servico.nome} (${servico.duracaoMin} min) com ${profissional.nome}, ${profissional.unidade}, ${quando(inicio)}, para ${paraQuem}.`;
  return guardar(quem, { tipo: "agendamento", agendaId: e.agendaId, servicoId: e.servicoId, paciente, inicio, duracaoMin: servico.duracaoMin }, resumo, agora);
}

export async function prepararRemarcacao(
  agenda: Agenda,
  e: { consultaId: number; inicio: string },
  quem: string,
  agora: Date,
): Promise<Preparado> {
  const inicio = normalizarInicio(e.inicio, agora);
  const c = await agenda.lerConsulta(e.consultaId);
  if (c.cancelada) throw new ErroAgenda("ENTRADA_INVALIDA", "Esta consulta está cancelada e não pode ser remarcada.");
  if (c.servicoId === null) throw new ErroAgenda("ENTRADA_INVALIDA", "Esta consulta não tem serviço e não pode ser remarcada por aqui.");
  if (c.inicio === inicio) throw new ErroAgenda("ENTRADA_INVALIDA", "A consulta já está neste horário.");
  if (
    reservado(c.agendaId, inicio, somar(inicio, c.duracaoMin), agora.getTime(), c.id) ||
    !(await agenda.horarioLivre({ agendaId: c.agendaId, servicoId: c.servicoId, inicio }))
  ) {
    throw new ErroAgenda("HORARIO_OCUPADO", OCUPADO);
  }
  const resumo = `Remarcar a consulta de ${c.pacienteNome} (${c.servicoNome ?? "serviço"}) de ${quando(c.inicio)} para ${quando(inicio)}, com o mesmo profissional.`;
  return guardar(quem, { tipo: "remarcacao", consultaId: c.id, agendaId: c.agendaId, servicoId: c.servicoId, inicio, duracaoMin: c.duracaoMin }, resumo, agora);
}

export async function prepararTrocaDeTelefone(
  agenda: Agenda,
  e: { pacienteId: number; telefone: string },
  quem: string,
  agora: Date,
): Promise<Preparado> {
  const telefone = normalizarTelefone(e.telefone);
  const p = await agenda.lerPaciente(e.pacienteId);
  if (mesmoNumero(p.telefone, telefone)) throw invalido("O cadastro já tem este telefone.");
  const resumo = `Trocar o telefone no cadastro de ${p.nome} de ${p.telefone ?? "(sem telefone)"} para ${telefone}.`;
  return guardar(quem, { tipo: "troca_de_telefone", pacienteId: p.id, telefone }, resumo, agora);
}

export async function prepararCancelamento(
  agenda: Agenda,
  e: { consultaId: number },
  quem: string,
  agora: Date,
): Promise<Preparado> {
  const c = await agenda.lerConsulta(e.consultaId);
  if (c.cancelada) throw new ErroAgenda("ENTRADA_INVALIDA", "Esta consulta já está cancelada.");
  const resumo = `Cancelar a consulta de ${c.pacienteNome} (${c.servicoNome ?? "serviço"}) de ${quando(c.inicio)}.`;
  return guardar(quem, { tipo: "cancelamento", consultaId: c.id }, resumo, agora);
}

const NAO_CONFERIU = (id: number) =>
  `O pedido foi enviado, mas a leitura de conferência não bateu. Confira a consulta ${id} na agenda antes de tentar de novo.`;

async function executar(agenda: Agenda, r: Registro, agoraMs: number): Promise<ResultadoEscrita> {
  const op = r.op;
  if (op.tipo === "troca_de_telefone") {
    await agenda.trocarTelefone({ id: op.pacienteId, telefone: op.telefone });
    if (!mesmoNumero((await agenda.lerPaciente(op.pacienteId)).telefone, op.telefone)) {
      throw new ErroAgenda("DOCTORALIA_FORA", `O pedido foi enviado, mas a leitura de conferência não bateu. Confira a ficha do paciente ${op.pacienteId} antes de tentar de novo.`);
    }
    return { operacao: op.tipo, paciente_id: op.pacienteId, inicio: null, resumo: `Feito. ${r.resumo}` };
  }
  if (op.tipo === "agendamento") {
    if (
      reservado(op.agendaId, op.inicio, somar(op.inicio, op.duracaoMin), agoraMs) ||
      !(await agenda.horarioLivre({ agendaId: op.agendaId, servicoId: op.servicoId, inicio: op.inicio }))
    ) {
      throw new ErroAgenda("HORARIO_OCUPADO", OCUPADO);
    }
    // Reserva antes de gravar: outra confirmação para o mesmo horário, enquanto esta roda, já encontra ocupado.
    reservar(op.agendaId, op.inicio, op.duracaoMin, -agoraMs, agoraMs);
    let pacienteId: number;
    let cadastrado: number | undefined;
    let enderecoPendente = false;
    let conferirTelefone = false;
    if (typeof op.paciente === "number") pacienteId = op.paciente;
    else {
      const { telefone } = op.paciente;
      const novo = await agenda.criarPaciente({ agendaId: op.agendaId, ...op.paciente }).catch((e: unknown) => {
        if (telefone || !(e instanceof ErroAgenda) || e.codigo !== "DOCTORALIA_FORA") throw e;
        throw new ErroAgenda("DOCTORALIA_FORA", "O cadastro sem telefone não passou no Doctoralia. Confira com buscar_paciente se a ficha foi criada; se não foi, prepare de novo com um telefone (no mesmo horário, espere 2 minutos).");
      });
      cadastrado = novo.id;
      enderecoPendente = novo.enderecoPendente === true;
      pacienteId = cadastrado;
      // Número estrangeiro: confere como ficou. Falha aqui não derruba a marcação, só avisa.
      if (telefone.startsWith("+")) {
        conferirTelefone = await agenda.lerPaciente(novo.id).then(
          (p) => !mesmoNumero(p.telefone, telefone),
          () => true,
        );
      }
    }
    const { id } = await agenda.criarConsulta({ agendaId: op.agendaId, servicoId: op.servicoId, pacienteId, inicio: op.inicio });
    const lida = await agenda.lerConsulta(id);
    if (lida.cancelada || lida.inicio !== op.inicio || lida.agendaId !== op.agendaId || lida.pacienteId !== pacienteId) {
      throw new ErroAgenda("DOCTORALIA_FORA", NAO_CONFERIU(id));
    }
    reservar(op.agendaId, op.inicio, lida.duracaoMin, id, agoraMs);
    reservas = reservas.filter((x) => x.consultaId !== -agoraMs);
    return {
      operacao: op.tipo,
      consulta_id: id,
      inicio: lida.inicio,
      ...(cadastrado !== undefined ? { paciente_id_novo: cadastrado } : {}),
      resumo: `Feito. ${r.resumo}` +
        (enderecoPendente ? " Atenção: o endereço do paciente não pôde ser gravado; complete na ficha dele no Doctoralia." : "") +
        (conferirTelefone ? " Atenção: confira o telefone na ficha do paciente no Doctoralia." : ""),
    };
  }
  if (op.tipo === "remarcacao") {
    const antes = await agenda.lerConsulta(op.consultaId);
    if (antes.cancelada) throw new ErroAgenda("ENTRADA_INVALIDA", "Esta consulta foi cancelada depois da preparação.");
    if (
      reservado(op.agendaId, op.inicio, somar(op.inicio, op.duracaoMin), agoraMs, op.consultaId) ||
      !(await agenda.horarioLivre({ agendaId: op.agendaId, servicoId: op.servicoId, inicio: op.inicio }))
    ) {
      throw new ErroAgenda("HORARIO_OCUPADO", OCUPADO);
    }
    await agenda.moverConsulta({ id: op.consultaId, agendaId: op.agendaId, inicio: op.inicio });
    const lida = await agenda.lerConsulta(op.consultaId);
    if (lida.cancelada || lida.inicio !== op.inicio) throw new ErroAgenda("DOCTORALIA_FORA", NAO_CONFERIU(op.consultaId));
    reservar(op.agendaId, op.inicio, lida.duracaoMin, op.consultaId, agoraMs);
    return { operacao: op.tipo, consulta_id: op.consultaId, inicio: lida.inicio, resumo: `Feito. ${r.resumo}` };
  }
  await agenda.cancelarConsulta({ id: op.consultaId });
  const lida = await agenda.lerConsulta(op.consultaId);
  if (!lida.cancelada) throw new ErroAgenda("DOCTORALIA_FORA", NAO_CONFERIU(op.consultaId));
  return { operacao: op.tipo, consulta_id: op.consultaId, inicio: null, resumo: `Feito. ${r.resumo}` };
}

export async function confirmarOperacao(agenda: Agenda, codigo: string, quem: string, agora: Date): Promise<ResultadoEscrita> {
  const chave = codigo.trim().toUpperCase();
  const r = registros.get(chave);
  // Código de outra credencial responde igual a código inexistente.
  if (!r || r.quem !== quem) throw new ErroAgenda("CODIGO_EXPIRADO", "Código inválido ou expirado. Prepare a operação de novo.");
  if (r.resultado) return r.resultado;
  if (r.executando) return r.executando;
  if (agora.getTime() > r.expira) {
    registros.delete(chave);
    throw new ErroAgenda("CODIGO_EXPIRADO", "Código expirado (vale 5 minutos). Prepare a operação de novo.");
  }
  r.executando = executar(agenda, r, agora.getTime()).then(
    (resultado) => {
      r.resultado = resultado;
      delete r.executando;
      try {
        aoGravar();
      } catch {
        // o espelho é secundário: nunca derruba a resposta da escrita
      }
      return resultado;
    },
    (e: unknown) => {
      // Falhou: o código morre. Repetir às cegas um pedido que talvez tenha gravado arrisca duplicar.
      // A reserva provisória fica até vencer: se o pedido chegou a gravar, o horário está mesmo ocupado.
      registros.delete(chave);
      throw e;
    },
  );
  return r.executando;
}
