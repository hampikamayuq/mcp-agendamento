import nodemailer from "nodemailer";
import type { Config } from "./config.js";
import type { Agenda } from "./agenda/tipos.js";

export interface Avisador {
  sessaoCaiu(): Promise<void>;
  sessaoVoltou(): void;
}

type Enviar = (assunto: string, texto: string) => Promise<void>;

const INTERVALO_MS = 6 * 60 * 60 * 1000;

const ASSUNTO = "Robô Doctoralia: a sessão caiu — precisa logar de novo";
const TEXTO = `A agenda dos agentes e a cópia para o Google Calendar pararam porque a sessão do robô no Doctoralia expirou.

Para voltar: no seu computador, na pasta do projeto mcp-agendamento, rode ./scripts/relogar-daqui.sh, faça o login na janela que abrir (o código, se pedirem, chega no Gmail do robô), abra a agenda e feche a janela. O resto é automático.

Enquanto isso, o Google Calendar fica com a última cópia (sem as mudanças novas).`;

function enviarPorSmtp(aviso: NonNullable<Config["aviso"]>): Enviar {
  return async (assunto, texto) => {
    const smtp = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user: aviso.usuario, pass: aviso.senhaApp.replace(/\s+/g, "") },
    });
    await smtp.sendMail({
      from: `Robô Agenda QARA <${aviso.usuario}>`,
      to: aviso.para,
      subject: assunto,
      text: texto,
    });
  };
}

export function criarAvisador(
  config: Config["aviso"],
  enviar?: Enviar,
  relogio: () => number = () => Date.now(),
): Avisador {
  const envio = enviar ?? (config ? enviarPorSmtp(config) : null);
  let ultimoEnvio: number | null = null;

  return {
    async sessaoCaiu() {
      if (!config || !envio) return;
      const agora = relogio();
      if (ultimoEnvio !== null && agora - ultimoEnvio < INTERVALO_MS) return;
      const anterior = ultimoEnvio;
      ultimoEnvio = agora; // reserva já, para falhas simultâneas não enviarem duas vezes
      try {
        await envio(ASSUNTO, TEXTO);
      } catch {
        ultimoEnvio = anterior; // não conta como enviado
        console.error("[avisos] falha ao enviar");
      }
    },
    sessaoVoltou() {
      ultimoEnvio = null;
    },
  };
}

export function comAviso(agenda: Agenda, avisador: Avisador): Agenda {
  async function observar<T>(fn: () => Promise<T>): Promise<T> {
    let valor: T;
    try {
      valor = await fn();
    } catch (e) {
      if ((e as { codigo?: string } | null)?.codigo === "SESSAO_EXPIRADA") {
        void avisador.sessaoCaiu().catch(() => {});
      }
      throw e;
    }
    avisador.sessaoVoltou();
    return valor;
  }

  return {
    listarProfissionais: () => observar(() => agenda.listarProfissionais()),
    listarServicos: (agendaId) => observar(() => agenda.listarServicos(agendaId)),
    horariosLivres: (p) => observar(() => agenda.horariosLivres(p)),
    consultas: (p) => observar(() => agenda.consultas(p)),
    buscarPaciente: (termo) => observar(() => agenda.buscarPaciente(termo)),
    // estado() não é sucesso nem falha: não mexe na contagem das 6 horas.
    estado: () => agenda.estado(),
    horarioLivre: (p) => observar(() => agenda.horarioLivre(p)),
    lerConsulta: (id) => observar(() => agenda.lerConsulta(id)),
    lerPaciente: (id) => observar(() => agenda.lerPaciente(id)),
    criarPaciente: (p) => observar(() => agenda.criarPaciente(p)),
    trocarTelefone: (p) => observar(() => agenda.trocarTelefone(p)),
    criarConsulta: (p) => observar(() => agenda.criarConsulta(p)),
    moverConsulta: (p) => observar(() => agenda.moverConsulta(p)),
    cancelarConsulta: (p) => observar(() => agenda.cancelarConsulta(p)),
  };
}
