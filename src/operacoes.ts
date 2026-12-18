import * as z from "zod/v4";
import { ErroAgenda, type Agenda } from "./agenda/tipos.js";

export type Nivel = 1 | 2 | 3;

export interface Operacao<E = unknown> {
  nome: string;
  nivel: Nivel;
  descricao: string;
  entrada: z.ZodType<E>;
  executar(agenda: Agenda, entrada: E, agora: Date): Promise<unknown>;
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
    async executar(agenda, e: EntradaHorarios) {
      return {
        horarios: await agenda.horariosLivres({
          agendaId: e.agenda_id,
          servicoId: e.servico_id,
          de: e.de,
          ate: e.ate,
        }),
      };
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
];

export function operacoesPara(nivel: Nivel): Operacao[] {
  return OPERACOES.filter((o) => o.nivel <= nivel);
}

export async function executarOperacao(
  nome: string,
  nivel: Nivel,
  entradaCrua: unknown,
  agenda: Agenda,
  agora: Date = new Date(),
): Promise<unknown> {
  const op = OPERACOES.find((o) => o.nome === nome);
  if (!op) throw new ErroAgenda("NAO_ENCONTRADO", `Operação '${nome}' não existe.`);
  if (op.nivel > nivel) {
    throw new ErroAgenda("SEM_PERMISSAO", `A operação '${nome}' exige permissão de nível ${op.nivel}.`);
  }
  const r = op.entrada.safeParse(entradaCrua ?? {});
  if (!r.success) throw new ErroAgenda("ENTRADA_INVALIDA", mensagemDe(r.error));
  if (regrasPeriodo[nome]) validarPeriodo(nome, r.data as { de: string; ate: string }, agora);
  return op.executar(agenda, r.data, agora);
}
