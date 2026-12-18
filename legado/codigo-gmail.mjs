// Busca no Gmail do robô o código de verificação que o Doctoralia manda no login.
// Usa IMAP com a SENHA DE APP do Gmail (não a senha da conta), lida do .env:
//   GMAIL_USUARIO=robo@exemplo.com
//   GMAIL_SENHA_APP=xxxx xxxx xxxx xxxx
// Só lê; marca a mensagem usada como lida para não reaproveitar código velho.
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";

/**
 * Espera chegar um e-mail do Doctoralia DEPOIS de `desde` e devolve o código.
 * Tenta por até `esperaMs` (o e-mail costuma levar segundos).
 */
export async function esperarCodigo({ desde, esperaMs = 120000, intervaloMs = 8000 } = {}) {
  const usuario = process.env.GMAIL_USUARIO;
  const senha = (process.env.GMAIL_SENHA_APP || "").replace(/\s+/g, "");
  if (!usuario || !senha) throw new Error("GMAIL_USUARIO/GMAIL_SENHA_APP ausentes no .env");

  const limite = Date.now() + esperaMs;
  while (Date.now() < limite) {
    const codigo = await procurar({ usuario, senha, desde });
    if (codigo) return codigo;
    await new Promise((r) => setTimeout(r, intervaloMs));
  }
  throw new Error("CODIGO_NAO_CHEGOU: nenhum e-mail do Doctoralia com código no prazo");
}

async function procurar({ usuario, senha, desde }) {
  const cliente = new ImapFlow({
    host: "imap.gmail.com", port: 993, secure: true,
    auth: { user: usuario, pass: senha }, logger: false,
  });
  await cliente.connect();
  try {
    const trava = await cliente.getMailboxLock("INBOX");
    try {
      // O IMAP só filtra por DIA; o horário exato é conferido abaixo.
      const uids = await cliente.search({ since: new Date(desde.getTime() - 86400000), seen: false });
      const candidatos = [];
      for (const uid of (uids || []).slice(-20)) {
        const msg = await cliente.fetchOne(uid, { source: true, internalDate: true });
        if (!msg || msg.internalDate < new Date(desde.getTime() - 60000)) continue;
        const m = await simpleParser(msg.source);
        const de = (m.from?.text || "").toLowerCase();
        if (!/doctoralia|docplanner/.test(de)) continue;
        const texto = `${m.subject || ""}\n${m.text || ""}\n${(m.html || "").replace(/<[^>]+>/g, " ")}`;
        const codigo = extrairCodigo(texto);
        if (codigo) candidatos.push({ uid, quando: msg.internalDate, codigo });
      }
      candidatos.sort((a, b) => b.quando - a.quando);
      const melhor = candidatos[0];
      if (melhor) await cliente.messageFlagsAdd(melhor.uid, ["\\Seen"]);
      return melhor?.codigo ?? null;
    } finally {
      trava.release();
    }
  } finally {
    await cliente.logout().catch(() => {});
  }
}

/** O código é o primeiro número de 4 a 8 dígitos que não parece ano nem telefone. */
export function extrairCodigo(texto) {
  const perto = texto.match(/c[óo]digo[^0-9]{0,80}(\d{4,8})(?!\d)/i);
  if (perto) return perto[1];
  for (const m of texto.matchAll(/(?<![\d/.,-])(\d{4,8})(?![\d/.,-])/g)) {
    const n = m[1];
    if (/^(19|20)\d{2}$/.test(n)) continue; // ano
    return n;
  }
  return null;
}
