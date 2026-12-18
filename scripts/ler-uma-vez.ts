// Verificação manual: lê a agenda de verdade e imprime SÓ contagens (nenhum nome).
// Uso: PASTA_PERFIL=./perfil npx tsx scripts/ler-uma-vez.ts
import { criarAgendaSessao } from "../src/agenda/sessao/adaptador.js";
import { abrirNavegador } from "../src/agenda/sessao/navegador.js";

const nav = abrirNavegador(process.env.PASTA_PERFIL ?? "./perfil");
try {
  const agenda = criarAgendaSessao(nav);
  const ymd = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  const hoje = new Date();
  const em7 = new Date(hoje.getTime() + 7 * 86400000);
  const profissionais = await agenda.listarProfissionais();
  const primeiro = profissionais[0];
  const servicos = primeiro ? await agenda.listarServicos(primeiro.agendaId) : [];
  const horarios =
    primeiro && servicos[0]
      ? await agenda.horariosLivres({ agendaId: primeiro.agendaId, servicoId: servicos[0].id, de: ymd(hoje), ate: ymd(em7) })
      : [];
  const { consultas } = await agenda.consultas({ de: ymd(hoje), ate: ymd(em7) });
  console.log({ profissionais: profissionais.length, servicos: servicos.length, horariosLivres7d: horarios.length, consultas7d: consultas.length });
} finally {
  await nav.fechar();
}
