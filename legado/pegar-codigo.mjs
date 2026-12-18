// Espera o e-mail do Doctoralia chegar no Gmail do robô e imprime SÓ o código.
// Roda na VPS (onde está a senha de app). Chamado pelo relogar-assistido.mjs do computador:
//   ssh root@VPS "sudo -u robo node /home/robo/doctoralia-sync/pegar-codigo.mjs <desde-ISO>"
import fs from "node:fs";
import path from "node:path";
import { esperarCodigo } from "./codigo-gmail.mjs";

const DIR = path.dirname(new URL(import.meta.url).pathname);
for (const l of fs.readFileSync(path.join(DIR, ".env"), "utf8").split("\n")) {
  const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const desde = new Date(process.argv[2] || Date.now() - 5 * 60000);
try {
  console.log(await esperarCodigo({ desde, esperaMs: 150000, intervaloMs: 6000 }));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
