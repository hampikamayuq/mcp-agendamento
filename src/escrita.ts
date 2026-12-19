import { randomBytes } from "node:crypto";
import { ErroAgenda, type Agenda, type HorarioLivre } from "./agenda/tipos.js";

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
  | { tipo: "agendamento"; agendaId: number; servicoId: number; pacienteId: number; inicio: string; duracaoMin: number }
  | { tipo: "remarcacao"; consultaId: number; agendaId: number; servicoId: number; inicio: string; duracaoMin: number }
  | { tipo: "cancelamento"; consultaId: number };

export interface ResultadoEscrita {
  operacao: Pendente["tipo"];
  consulta_id: number;
  inicio: string | null;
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

const OCUPADO = "Este horário não está mais livre. Busque os horários livres de novo e prepare outra vez.";

export async function prepararAgendamento(
  agenda: Agenda,
  e: { agendaId: number; servicoId: number; pacienteId: number; inicio: string },
  quem: string,
  agora: Date,
): Promise<Preparado> {
  const inicio = normalizarInicio(e.inicio, agora);
  const profissional = (await agenda.listarProfissionais()).find((p) => p.agendaId === e.agendaId);
  if (!profissional) throw new ErroAgenda("NAO_ENCONTRADO", "Profissional (agenda_id) não encontrado.");
  const servico = (await agenda.listarServicos(e.agendaId)).find((s) => s.id === e.servicoId);
  if (!servico) throw new ErroAgenda("NAO_ENCONTRADO", "Serviço não encontrado para este profissional.");
  const paciente = await agenda.lerPaciente(e.pacienteId);
  if (
    reservado(e.agendaId, inicio, somar(inicio, servico.duracaoMin), agora.getTime()) ||
    !(await agenda.horarioLivre({ agendaId: e.agendaId, servicoId: e.servicoId, inicio }))
  ) {
    throw new ErroAgenda("HORARIO_OCUPADO", OCUPADO);
  }
  const resumo = `Marcar ${servico.nome} (${servico.duracaoMin} min) com ${profissional.nome}, ${profissional.unidade}, ${quando(inicio)}, para ${paciente.nome}.`;
  return guardar(quem, { tipo: "agendamento", agendaId: e.agendaId, servicoId: e.servicoId, pacienteId: e.pacienteId, inicio, duracaoMin: servico.duracaoMin }, resumo, agora);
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
  if (op.tipo === "agendamento") {
    if (
      reservado(op.agendaId, op.inicio, somar(op.inicio, op.duracaoMin), agoraMs) ||
      !(await agenda.horarioLivre({ agendaId: op.agendaId, servicoId: op.servicoId, inicio: op.inicio }))
    ) {
      throw new ErroAgenda("HORARIO_OCUPADO", OCUPADO);
    }
    // Reserva antes de gravar: outra confirmação para o mesmo horário, enquanto esta roda, já encontra ocupado.
    reservar(op.agendaId, op.inicio, op.duracaoMin, -agoraMs, agoraMs);
    const { id } = await agenda.criarConsulta({ agendaId: op.agendaId, servicoId: op.servicoId, pacienteId: op.pacienteId, inicio: op.inicio });
    const lida = await agenda.lerConsulta(id);
    if (lida.cancelada || lida.inicio !== op.inicio || lida.agendaId !== op.agendaId || lida.pacienteId !== op.pacienteId) {
      throw new ErroAgenda("DOCTORALIA_FORA", NAO_CONFERIU(id));
    }
    reservar(op.agendaId, op.inicio, lida.duracaoMin, id, agoraMs);
    reservas = reservas.filter((x) => x.consultaId !== -agoraMs);
    return { operacao: op.tipo, consulta_id: id, inicio: lida.inicio, resumo: `Feito. ${r.resumo}` };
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
