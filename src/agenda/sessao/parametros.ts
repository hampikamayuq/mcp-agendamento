// PENDENTE DE SONDAGEM: nomes de parâmetros não confirmados; ajustar com a saída de scripts/sondar-consultas.mjs
// Este é o único arquivo onde esses nomes (suposições) vivem.

export function parametrosHorarios(p: { servicoId: number; de: string; ate: string }): Record<string, string> {
  return { from: p.de, to: p.ate, serviceId: String(p.servicoId) };
}

export function parametrosBuscaPaciente(termo: string): Record<string, string> {
  return { query: termo };
}
