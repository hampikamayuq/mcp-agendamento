import * as z from "zod/v4";
import { ErroAgenda, type Agenda } from "./agenda/tipos.js";
import {
  type EntradaPacienteNovo,
  confirmarOperacao,
  escritaLigada,
  prepararAgendamento,
  prepararCancelamento,
  prepararRemarcacao,
  prepararTrocaDeTelefone,
  semRecemMarcados,
} from "./escrita.js";

export type Nivel = 1 | 2 | 3;

export interface Operacao<E = unknown> {
  nome: string;
  nivel: Nivel;
  descricao: string;
  entrada: z.ZodType<E>;
  /** true: altera a agenda. Só existe com ESCRITA=true no servidor. */
  escrita?: boolean;
  /** `quem`: id da credencial que chamou (o código de confirmação fica preso a ela). */
  executar(agenda: Agenda, entrada: E, agora: Date, quem: string): Promise<unknown>;
}

const MS_DIA = 24 * 60 * 60 * 1000;

/** Data de hoje (AAAA-MM-DD) em America/Sao_Paulo. */
function hoje(agora: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(agora);
}

function emMs(data: string): number {
  return Date.parse(`${data}T00:00:00Z`);
}

function dataValida(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const ms = emMs(s);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === s;
}

const data = (campo: string) =>
  z.string().refine(dataValida, { message: `O campo '${campo}' deve ser uma data válida no formato AAAA-MM-DD.` });

const agendaId = z.number({ error: "O campo 'agenda_id' deve ser um número." }).int().positive();

/** Período com datas inclusivas. Limite em dias e, opcionalmente, proibição de datas passadas. */
function periodo(maxDias: number, permitePassado: boolean, agora: Date) {
  return z
    .object({ de: data("de"), ate: data("ate") })
    .check((ctx) => {
      const { de, ate } = ctx.value;
      if (!dataValida(de) || !dataValida(ate)) return;
      if (emMs(ate) < emMs(de)) {
        ctx.issues.push({
          code: "custom",
          input: ctx.value,
          path: ["ate"],
          message: "O fim do período ('ate') não pode ser antes do início ('de').",
        });
        return;
      }
      if (!permitePassado && de < hoje(agora)) {
        ctx.issues.push({
          code: "custom",
          input: ctx.value,
          path: ["de"],
          message: "O campo 'de' não pode estar no passado.",
        });
        return;
      }
      const dias = (emMs(ate) - emMs(de)) / MS_DIA + 1;
      if (dias > maxDias) {
        ctx.issues.push({
          code: "custom",
          input: ctx.value,
          path: ["ate"],
          message: `O período pode ter no máximo ${maxDias} dias por chamada.`,
        });
      }
    });
}

// O esquema de período depende de "agora"; por isso a entrada é validada em duas camadas:
// a forma (aqui) e o período (em validarPeriodo, chamado por executarOperacao).
const formaHorarios = z.object({
  agenda_id: agendaId,
  servico_id: z.number({ error: "O campo 'servico_id' deve ser um número." }).int().positive(),
  de: data("de"),
  ate: data("ate"),
});
const formaConsultas = z.object({
  de: data("de"),
  ate: data("ate"),
  agenda_id: agendaId.optional(),
});

type EntradaHorarios = z.infer<typeof formaHorarios>;
type EntradaConsultas = z.infer<typeof formaConsultas>;

/** Regras de período que dependem de "agora". Lança ErroAgenda ENTRADA_INVALIDA. */
const regrasPeriodo: Record<string, { maxDias: number; permitePassado: boolean }> = {
  buscar_horarios_livres: { maxDias: 14, permitePassado: false },
  listar_consultas: { maxDias: 31, permitePassado: true },
};

function mensagemDe(erro: z.ZodError): string {
  const i = erro.issues[0];
  if (!i) return "Entrada inválida.";
  const campo = i.path.length ? String(i.path[0]) : null;
  return campo && !i.message.includes(`'${campo}'`) ? `Campo '${campo}': ${i.message}` : i.message;
}

function validarPeriodo(nome: string, entrada: { de: string; ate: string }, agora: Date): void {
  const regra = regrasPeriodo[nome];
  if (!regra) return;
  const r = periodo(regra.maxDias, regra.permitePassado, agora).safeParse(entrada);
  if (!r.success) throw new ErroAgenda("ENTRADA_INVALIDA", r.error.issues[0]?.message ?? "Período inválido.");
}

const vazio = z.object({});
const idDe = (campo: string) => z.number({ error: `O campo '${campo}' deve ser um número.` }).int().positive();
/** Texto opcional; vazio conta como não informado (a validação de formato fica em escrita.ts). */
const opcionalDe = (campo: string) => z.string({ error: `O campo '${campo}' deve ser um texto.` }).optional();
const textoDe = (campo: string) => z.string({ error: `O campo '${campo}' deve ser um texto.` }).trim().min(1, `O campo '${campo}' é obrigatório.`);

export const OPERACOES: readonly Operacao[] = [
  {
    nome: "listar_profissionais",
    nivel: 1,
    descricao:
      "Lista os profissionais e as unidades da clínica, com o agenda_id de cada um. Use primeiro, para descobrir o agenda_id exigido pelas outras ferramentas.",
    entrada: vazio,
    async executar(agenda) {
      return { profissionais: await agenda.listarProfissionais() };
    },
  } satisfies Operacao<z.infer<typeof vazio>>,
  {
    nome: "listar_servicos",
    nivel: 1,
    descricao:
      "Lista os serviços (consultas e procedimentos) de um profissional, com duração e preço quando houver. Use para obter o servico_id antes de buscar horários.",
    entrada: z.object({ agenda_id: agendaId }),
    async executar(agenda, e) {
      return { servicos: await agenda.listarServicos(e.agenda_id) };
    },
  } satisfies Operacao<{ agenda_id: number }>,
  {
    nome: "buscar_horarios_livres",
    nivel: 1,
    descricao:
      "Busca os horários livres de um profissional para um serviço, entre duas datas inclusivas no formato AAAA-MM-DD. O período máximo é de 14 dias por chamada e não pode começar no passado.",
    entrada: formaHorarios,
    async executar(agenda, e: EntradaHorarios, agora) {
      const horarios = await agenda.horariosLivres({
        agendaId: e.agenda_id,
        servicoId: e.servico_id,
        de: e.de,
        ate: e.ate,
      });
      return { horarios: semRecemMarcados(horarios, agora) };
    },
  } satisfies Operacao<EntradaHorarios>,
  {
    nome: "estado_do_acesso",
    nivel: 1,
    descricao:
      "Informa se o acesso à agenda está funcionando e quando foi a última leitura. Use para diagnosticar quando outras ferramentas falham.",
    entrada: vazio,
    async executar(agenda) {
      return await agenda.estado();
    },
  } satisfies Operacao<z.infer<typeof vazio>>,
  {
    nome: "listar_consultas",
    nivel: 2,
    descricao:
      "Lista as consultas marcadas e os bloqueios da agenda entre duas datas inclusivas (AAAA-MM-DD), de todos os profissionais ou de um só. O período máximo é de 31 dias; datas passadas são aceitas.",
    entrada: formaConsultas,
    async executar(agenda, e: EntradaConsultas) {
      const { consultas, bloqueios } = await agenda.consultas({
        de: e.de,
        ate: e.ate,
        ...(e.agenda_id !== undefined ? { agendaId: e.agenda_id } : {}),
      });
      return { consultas, bloqueios };
    },
  } satisfies Operacao<EntradaConsultas>,
  {
    nome: "buscar_paciente",
    nivel: 2,
    descricao:
      "Busca pacientes cadastrados por nome ou telefone, com pelo menos 3 caracteres. Use para identificar o paciente antes de consultar a agenda dele.",
    entrada: z.object({
      termo: z.string({ error: "O campo 'termo' deve ser um texto." }).trim().min(3, "O campo 'termo' precisa ter pelo menos 3 caracteres."),
    }),
    async executar(agenda, e) {
      return { pacientes: await agenda.buscarPaciente(e.termo) };
    },
  } satisfies Operacao<{ termo: string }>,
  {
    nome: "preparar_agendamento",
    nivel: 3,
    escrita: true,
    descricao:
      "Primeira etapa para marcar uma consulta: confere profissional, serviço, paciente e se o horário está livre, NÃO altera nada e devolve um resumo e um código válido por 5 minutos. Mostre o resumo à pessoa e, se ela concordar, chame confirmar_operacao com o código. O horário ('inicio') deve ser um dos devolvidos por buscar_horarios_livres, no formato AAAA-MM-DDTHH:MM. Informe 'paciente_id' (de buscar_paciente) OU 'paciente_novo' com nome completo e telefone, nunca os dois. Telefone brasileiro: com DDD. Estrangeiro: com + e o código do país (ex.: +1 202 555 0123). Sem telefone só se houver 'email'; busque antes com buscar_paciente e só use 'paciente_novo' se a pessoa não tiver cadastro (ele é criado na confirmação). Em 'paciente_novo' também cabem, se a pessoa informar (nunca invente nem peça além do que ela deu): 'cpf' OU 'passaporte', 'data_nascimento' (AAAA-MM-DD ou DD/MM/AAAA), 'sexo' (feminino, masculino ou outro), 'email', e o endereço em 'cep', 'rua', 'numero', 'bairro', 'cidade' e 'estado' (sigla). O paciente pode receber aviso do Doctoralia, conforme a configuração da agenda.",
    entrada: z.object({
      agenda_id: agendaId,
      servico_id: idDe("servico_id"),
      paciente_id: idDe("paciente_id").optional(),
      paciente_novo: z
        .object({
          nome: textoDe("paciente_novo.nome"),
          telefone: opcionalDe("paciente_novo.telefone"),
          cpf: opcionalDe("paciente_novo.cpf"),
          passaporte: opcionalDe("paciente_novo.passaporte"),
          data_nascimento: opcionalDe("paciente_novo.data_nascimento"),
          sexo: opcionalDe("paciente_novo.sexo"),
          email: opcionalDe("paciente_novo.email"),
          cep: opcionalDe("paciente_novo.cep"),
          rua: opcionalDe("paciente_novo.rua"),
          numero: opcionalDe("paciente_novo.numero"),
          bairro: opcionalDe("paciente_novo.bairro"),
          cidade: opcionalDe("paciente_novo.cidade"),
          estado: opcionalDe("paciente_novo.estado"),
        })
        .optional(),
      inicio: textoDe("inicio"),
    }),
    async executar(agenda, e, agora, quem) {
      return prepararAgendamento(
        agenda,
        {
          agendaId: e.agenda_id,
          servicoId: e.servico_id,
          inicio: e.inicio,
          ...(e.paciente_id !== undefined ? { pacienteId: e.paciente_id } : {}),
          ...(e.paciente_novo !== undefined ? { pacienteNovo: e.paciente_novo } : {}),
        },
        quem,
        agora,
      );
    },
  } satisfies Operacao<{ agenda_id: number; servico_id: number; paciente_id?: number | undefined; paciente_novo?: EntradaPacienteNovo | undefined; inicio: string }>,
  {
    nome: "preparar_remarcacao",
    nivel: 3,
    escrita: true,
    descricao:
      "Primeira etapa para remarcar uma consulta para outro horário do mesmo profissional: confere a consulta e se o novo horário está livre, NÃO altera nada e devolve um resumo e um código válido por 5 minutos. O consulta_id vem de listar_consultas; 'novo_inicio' no formato AAAA-MM-DDTHH:MM. Depois chame confirmar_operacao.",
    entrada: z.object({ consulta_id: idDe("consulta_id"), novo_inicio: textoDe("novo_inicio") }),
    async executar(agenda, e, agora, quem) {
      return prepararRemarcacao(agenda, { consultaId: e.consulta_id, inicio: e.novo_inicio }, quem, agora);
    },
  } satisfies Operacao<{ consulta_id: number; novo_inicio: string }>,
  {
    nome: "preparar_cancelamento",
    nivel: 3,
    escrita: true,
    descricao:
      "Primeira etapa para cancelar uma consulta: confere a consulta, NÃO altera nada e devolve um resumo e um código válido por 5 minutos. O consulta_id vem de listar_consultas. Depois chame confirmar_operacao.",
    entrada: z.object({ consulta_id: idDe("consulta_id") }),
    async executar(agenda, e, agora, quem) {
      return prepararCancelamento(agenda, { consultaId: e.consulta_id }, quem, agora);
    },
  } satisfies Operacao<{ consulta_id: number }>,
  {
    nome: "preparar_troca_de_telefone",
    nivel: 3,
    escrita: true,
    descricao:
      "Primeira etapa para trocar o telefone no cadastro de um paciente que já existe: NÃO altera nada e devolve um resumo (número atual e novo) e um código válido por 5 minutos. O paciente_id vem de buscar_paciente. Telefone brasileiro com DDD; estrangeiro com + e o código do país. Muda só o telefone. Depois chame confirmar_operacao.",
    entrada: z.object({ paciente_id: idDe("paciente_id"), telefone: textoDe("telefone") }),
    async executar(agenda, e, agora, quem) {
      return prepararTrocaDeTelefone(agenda, { pacienteId: e.paciente_id, telefone: e.telefone }, quem, agora);
    },
  } satisfies Operacao<{ paciente_id: number; telefone: string }>,
  {
    nome: "confirmar_operacao",
    nivel: 3,
    escrita: true,
    descricao:
      "Segunda etapa: executa a operação preparada (marcar, remarcar, cancelar ou trocar telefone) com o código recebido. Grava no Doctoralia e lê de volta antes de responder (ao marcar ou remarcar, confere o horário de novo). O mesmo código usado duas vezes devolve o mesmo resultado, sem duplicar. Se falhar, o código deixa de valer: confira a agenda com listar_consultas antes de preparar outra vez.",
    entrada: z.object({ codigo: textoDe("codigo") }),
    async executar(agenda, e, agora, quem) {
      return confirmarOperacao(agenda, e.codigo, quem, agora);
    },
  } satisfies Operacao<{ codigo: string }>,
];

/** Com a escrita desligada, as operações de escrita não existem para ninguém. */
export function operacoesPara(nivel: Nivel): Operacao[] {
  return OPERACOES.filter((o) => o.nivel <= nivel && (!o.escrita || escritaLigada()));
}

export async function executarOperacao(
  nome: string,
  nivel: Nivel,
  entradaCrua: unknown,
  agenda: Agenda,
  agora: Date = new Date(),
  quem = "",
): Promise<unknown> {
  const op = OPERACOES.find((o) => o.nome === nome && (!o.escrita || escritaLigada()));
  if (!op) throw new ErroAgenda("NAO_ENCONTRADO", `Operação '${nome}' não existe.`);
  if (op.nivel > nivel) {
    throw new ErroAgenda("SEM_PERMISSAO", `A operação '${nome}' exige permissão de nível ${op.nivel}.`);
  }
  const r = op.entrada.safeParse(entradaCrua ?? {});
  if (!r.success) throw new ErroAgenda("ENTRADA_INVALIDA", mensagemDe(r.error));
  if (regrasPeriodo[nome]) validarPeriodo(nome, r.data as { de: string; ate: string }, agora);
  return op.executar(agenda, r.data, agora, quem);
}
