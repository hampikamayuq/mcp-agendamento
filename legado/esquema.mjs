// Mostra a ESTRUTURA de uma resposta capturada (chaves e tipos), sem os valores.
// Assim dá para entender o formato da agenda sem expor nome nem telefone de paciente.
// Uso: node esquema.mjs captura/0007.json
import fs from "node:fs";

function forma(v, prof = 0) {
  if (prof > 6) return "…";
  if (Array.isArray(v)) return v.length ? [forma(v[0], prof + 1), `(${v.length} itens)`] : [];
  if (v && typeof v === "object") {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = forma(x, prof + 1);
    return o;
  }
  if (typeof v === "string") {
    if (/^\d{4}-\d{2}-\d{2}/.test(v)) return "data:" + v.slice(0, 19); // data/hora não identifica ninguém
    return `texto(${v.length})`;
  }
  return typeof v;
}

const dados = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
console.log(JSON.stringify(forma(dados), null, 1));
