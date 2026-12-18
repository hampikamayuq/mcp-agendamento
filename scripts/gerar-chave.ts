import { gerarChave } from "../src/permissoes.js";

const [id, nivelTexto] = process.argv.slice(2);
const nivel = Number(nivelTexto);

if (!id || ![1, 2, 3].includes(nivel)) {
  console.error("Uso: npm run gerar-chave -- <id> <nivel 1|2|3>");
  process.exit(1);
}

const { chave, sha256 } = gerarChave();
console.log(`Chave (mostrada só desta vez, guarde-a): ${chave}`);
console.log("Linha para colar em \"chaves\" no credenciais.json:");
console.log(JSON.stringify({ id, sha256, nivel }));
