// PENDENTE DE SONDAGEM: nomes de parâmetros não confirmados; ajustar com a saída de scripts/sondar-consultas.mjs
// Este é o único arquivo onde esses nomes (suposições) vivem.
//
// Horários, conferido na VPS em 2026-12-19: os nomes são startDate/endDate (from/to dava 400) e endDate é
// EXCLUSIVO (21..21 dá 400; 21..22 devolve só o dia 21). Como "ate" é inclusivo aqui, vai ate + 1 dia.
// serviceId é aceito mas IGNORADO pelo Doctoralia (mesma resposta com id inexistente): o nome do filtro
// de serviço segue pendente. A busca de paciente também segue pendente.

function diaSeguinte(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function parametrosHorarios(p: { servicoId: number; de: string; ate: string }): Record<string, string> {
  return { startDate: p.de, endDate: diaSeguinte(p.ate), serviceId: String(p.servicoId) };
}

export function parametrosBuscaPaciente(termo: string): Record<string, string> {
  return { query: termo };
}
