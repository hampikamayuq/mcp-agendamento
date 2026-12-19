// Nomes dos parâmetros que o Doctoralia espera. Este é o único arquivo onde eles vivem.
// Conferidos em 2026-12-19 contra o código da própria tela (docplanner.doctoralia.com.br) e contra a API:
//
// Horários (GET /api/schedules/{id}/slots): a tela manda StartDate, EndDate e Duration. EndDate é EXCLUSIVO
// (21..21 dá 400; 21..22 devolve só o dia 21); como "ate" é inclusivo aqui, vai ate + 1 dia. Não existe filtro
// por serviço, e Duration não muda a resposta (15, 30, 60, 120 ou ausente devolvem a mesma grade): o Doctoralia
// devolve a grade crua da agenda e é a tela que encaixa a duração do serviço. Por isso nada de serviço vai aqui.
//
// Pacientes (GET /api/patients/search): o nome é "filter" ("query" dá erro). Conferido só com um nome
// inexistente (resposta: lista vazia); os campos de um resultado real seguem PENDENTES de conferência.

function diaSeguinte(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function parametrosHorarios(p: { servicoId: number; de: string; ate: string }): Record<string, string> {
  return { startDate: p.de, endDate: diaSeguinte(p.ate) };
}

export function parametrosBuscaPaciente(termo: string): Record<string, string> {
  return { filter: termo };
}
