// Manda um e-mail de aviso pelo Gmail do robô (SMTP com a senha de app do .env).
// Uso: node avisar.mjs "Assunto" "Texto"
// Destino: AVISO_PARA no .env (um ou mais e-mails separados por vírgula).
import fs from "node:fs";
import path from "node:path";
import nodemailer from "nodemailer";

const DIR = path.dirname(new URL(import.meta.url).pathname);
for (const l of (fs.existsSync(path.join(DIR, ".env")) ? fs.readFileSync(path.join(DIR, ".env"), "utf8") : "").split("\n")) {
  const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { GMAIL_USUARIO: de, GMAIL_SENHA_APP: senha, AVISO_PARA: para } = process.env;
if (!de || !senha || !para) {
  console.error("AVISO não enviado: falta GMAIL_USUARIO, GMAIL_SENHA_APP ou AVISO_PARA no .env");
  process.exit(1);
}
const [assunto = "Robô Doctoralia", texto = ""] = process.argv.slice(2);
const smtp = nodemailer.createTransport({
  host: "smtp.gmail.com", port: 465, secure: true,
  auth: { user: de, pass: senha.replace(/\s+/g, "") },
});
await smtp.sendMail({ from: `Robô Agenda QARA <${de}>`, to: para, subject: assunto, text: texto });
console.log("Aviso enviado.");
