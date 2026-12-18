// Autorização ÚNICA do robô no Google Calendar (OAuth de "app para computador").
// Abre o navegador, você entra com a conta do robô e autoriza. O token de renovação
// fica em google-token.json (só nesta máquina) e o robô passa a se virar sozinho.
//
// Pré-requisito: google-oauth-client.json (baixado em Google Auth Platform › Clientes).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { exec } from "node:child_process";
import { google } from "googleapis";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const cli = JSON.parse(fs.readFileSync(path.join(DIR, "google-oauth-client.json"), "utf8"));
const { client_id, client_secret } = cli.installed ?? cli.web;
const PORTA = 53682;
const oauth = new google.auth.OAuth2(client_id, client_secret, `http://127.0.0.1:${PORTA}`);

const url = oauth.generateAuthUrl({
  access_type: "offline",
  prompt: "consent", // garante o refresh token
  scope: ["https://www.googleapis.com/auth/calendar.events"],
});

const servidor = http.createServer(async (req, res) => {
  const code = new URL(req.url, `http://127.0.0.1:${PORTA}`).searchParams.get("code");
  if (!code) { res.end("Sem código."); return; }
  const { tokens } = await oauth.getToken(code);
  if (!tokens.refresh_token) { res.end("O Google não devolveu refresh token. Rode de novo."); return; }
  fs.writeFileSync(path.join(DIR, "google-token.json"), JSON.stringify(tokens), { mode: 0o600 });
  res.end("Autorizado. Pode fechar esta aba.");
  console.log("OK: google-token.json gravado.");
  servidor.close();
});
servidor.listen(PORTA, "127.0.0.1", () => {
  console.log("Abrindo o navegador para autorizar…");
  exec(`xdg-open '${url}'`);
});
