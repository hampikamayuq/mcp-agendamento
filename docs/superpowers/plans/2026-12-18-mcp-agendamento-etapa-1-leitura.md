# MCP de agendamento Doctoralia — Etapa 1 (leitura) — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Um servidor publicado em `https://agenda.dermatocopacabana.com.br` que dá a agentes (por MCP e por HTTP/JSON) leitura real da agenda do Doctoralia: profissionais, serviços, horários livres, consultas e pacientes, com permissões por credencial, e que mantém o espelho no Google Calendar.

**Architecture:** Um catálogo único de operações (nome, nível, validação, execução) é exposto por duas portas, MCP e HTTP. As operações falam com uma interface `Agenda`; nesta etapa há dois adaptadores: um falso em memória (testes) e o de sessão, que mantém o Chrome do robô aberto e usa a interface interna do Doctoralia Pro. Um invólucro de proteção limita e guarda em cache os pedidos ao Doctoralia.

**Tech Stack:** Node 22, TypeScript (ESM), `@modelcontextprotocol/server` + `@modelcontextprotocol/express` + `@modelcontextprotocol/node` (SDK v2), Express, `zod/v4`, Playwright (canal `chrome`), `googleapis`, `jose`, `nodemailer`, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-18-mcp-agendamento-doctoralia-design.md`

**Este plano cobre só a etapa 1 do desenho.** As etapas 2 (escrita), 3 (ligar a Tawany e ajustar o prompt) e 4 (API oficial) ganham planos próprios; a 2 e a 4 dependem de coisas que ainda não existem (captura dos pedidos de escrita; credenciais da Doctoralia). A seção final lista o que cada uma precisa.

## Global Constraints

- Fuso: todo horário é hora local de `America/Sao_Paulo`, no formato `AAAA-MM-DDTHH:MM:SS` sem fuso, como o Doctoralia manda. O processo fixa `process.env.TZ = "America/Sao_Paulo"` na primeira linha de `src/servidor.ts`.
- Nomes de ferramentas, operações, campos e mensagens em português, sem acentos nos identificadores.
- Níveis de permissão: `1` horários, `2` agenda, `3` escrita. Nenhuma operação de escrita existe nesta etapa.
- `buscar_horarios_livres`: período máximo de 14 dias por chamada. `listar_consultas`: máximo de 31 dias.
- Nenhum nome, telefone, e-mail, documento ou observação de paciente em registros (auditoria, logs, mensagens de erro).
- Nada de credenciais, `perfil/`, `captura/`, `agenda.json`, `.env` ou `credenciais.json` no repositório; todos entram no `.gitignore` na Tarefa 1.
- Pedidos ao Doctoralia: no máximo 1 por vez e pelo menos 500 ms entre o início de um e o do seguinte.
- Códigos de erro estáveis: `HORARIO_OCUPADO`, `SESSAO_EXPIRADA`, `SEM_PERMISSAO`, `CODIGO_EXPIRADO`, `DOCTORALIA_FORA`, mais `ENTRADA_INVALIDA` e `NAO_ENCONTRADO` (acrescentados por este plano).
- O SDK de MCP está na versão 2 e é recente: antes de usar uma função dele, confira a assinatura na documentação atual (Context7, biblioteca `/modelcontextprotocol/typescript-sdk`).
- `legado/` é referência de leitura; não é importado pelo código novo.

## Review Focus

1. **Sessão cai no meio de um pedido** (o Doctoralia responde 401/403 ou redireciona para o login): a operação devolve `SESSAO_EXPIRADA`, nunca dado em cache como se fosse atual, e sai no máximo um e-mail de aviso a cada 6 horas. → testes nas Tarefas 4, 6 e 11.
2. **Horário ocupado ou já passado aparecendo como livre**: itens com `isBusy: true` e horários de hoje anteriores a "agora" não são devolvidos. → teste na Tarefa 5.
3. **Credencial de nível 1 tentando ver pacientes**: `listar_consultas` e `buscar_paciente` não aparecem na lista de ferramentas MCP dela e devolvem `SEM_PERMISSAO` por HTTP. → testes nas Tarefas 9 e 10.
4. **Período inválido** (fim antes do início, mais de 14 dias, data no passado, data malformada): `ENTRADA_INVALIDA` com mensagem que diz o limite, sem chamar o Doctoralia. → teste na Tarefa 3.
5. **Resposta do Doctoralia com formato diferente do esperado** (campo ausente, lista vazia, HTML no lugar de JSON): `DOCTORALIA_FORA` com mensagem clara, sem derrubar o processo e sem devolver lista vazia como se não houvesse horários. → testes nas Tarefas 5 e 6.

---

## Estrutura de arquivos

```
src/
  config.ts                 lê e valida variáveis de ambiente
  agenda/tipos.ts           tipos do domínio, interface Agenda, ErroAgenda
  agenda/falso.ts           adaptador em memória para testes
  agenda/protecao.ts        fila (1 por vez, 500 ms) + cache, envolvendo uma Agenda
  agenda/sessao/mapear.ts   funções puras: JSON do Doctoralia → tipos do domínio
  agenda/sessao/navegador.ts mantém o Chrome aberto e faz pedidos autenticados
  agenda/sessao/adaptador.ts implementa Agenda com navegador + mapear
  operacoes.ts              catálogo de operações (nome, nível, entrada, execução)
  permissoes.ts             credenciais, níveis, verificação de chave e de token OAuth
  auditoria.ts              registro JSONL sem dado de paciente
  avisos.ts                 e-mail de sessão caída, no máximo 1 a cada 6 h
  portas/mcp.ts             servidor MCP por pedido, ferramentas conforme o nível
  portas/http.ts            POST /api/v1/:operacao
  espelho/google.ts         cópia para o Google Calendar (porte de legado/sincronizar.mjs)
  servidor.ts               junta tudo, sobe o Express, agenda o espelho
tests/
  fixtures/*.json           respostas fictícias no formato do Doctoralia
  *.test.ts                 um arquivo por módulo de src/
scripts/
  sondar-consultas.mjs      descobre os parâmetros de URL dos pedidos de leitura
  relogar-daqui.sh, relogar-assistido.mjs   relogin assistido (porte do legado)
deploy/
  agenda.service            unidade systemd
  Caddyfile                 proxy HTTPS
docs/
  publicacao.md             roteiro para o dono publicar na VPS
  conectar-agentes.md       como ligar Claude, ChatGPT, Muse e o CRM
```

---

### Tarefa 0: Pré-requisitos do dono (sem código)

Nada aqui é feito pelo implementador; as Tarefas 1 a 5 e 7 a 13 não dependem disto, a 6 e a 14 dependem.

- [ ] Voltar o compartilhamento de `doctoralia-sync.zip` no Drive para "restrito".
- [ ] Criar o registro DNS `agenda.dermatocopacabana.com.br` → `72.61.25.171`.
- [ ] Rodar `node scripts/sondar-consultas.mjs` (entregue na Tarefa 1) no computador onde a sessão do robô está viva e mandar a saída. Ela mostra método, URL **com parâmetros** e nomes dos campos do corpo dos pedidos de horários livres, serviços e busca de paciente. A captura antiga cortou os parâmetros da URL, então eles são desconhecidos.
- [ ] Escolher um provedor de login OAuth para Claude e ChatGPT e criar o aplicativo nele (ver `docs/conectar-agentes.md`, Tarefa 15). Sem isso, o servidor funciona só com chaves.

### Tarefa 1: Base do projeto, configuração e sondagem

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.env.exemplo`, `src/config.ts`, `scripts/sondar-consultas.mjs`
- Test: `tests/config.test.ts`

**Interfaces:**
- Produces: `carregarConfig(env: NodeJS.ProcessEnv): Config`

```ts
export interface Config {
  porta: number;                 // PORTA, padrão 8787
  urlPublica: URL;               // URL_PUBLICA, ex. https://agenda.dermatocopacabana.com.br
  adaptador: "sessao" | "falso"; // ADAPTADOR, padrão "sessao"
  pastaPerfil: string;           // PASTA_PERFIL, padrão ./perfil
  arquivoCredenciais: string;    // ARQUIVO_CREDENCIAIS, padrão ./credenciais.json
  arquivoAuditoria: string;      // ARQUIVO_AUDITORIA, padrão ./auditoria.jsonl
  oauth: { emissor: URL; audiencia: string } | null; // OAUTH_EMISSOR + OAUTH_AUDIENCIA; null se ausentes
  espelho: { calendarioId: string; dias: number } | null; // GOOGLE_CALENDAR_ID, DIAS (padrão 30)
  aviso: { usuario: string; senhaApp: string; para: string[] } | null; // GMAIL_USUARIO, GMAIL_SENHA_APP, AVISO_PARA
}
```

- [ ] **Step 1:** `package.json` com `"type": "module"`, scripts `build` (`tsc`), `test` (`vitest run`), `start` (`node dist/servidor.js`); dependências da seção Tech Stack. `.gitignore` com: `node_modules/ dist/ perfil/ captura/ .env credenciais.json auditoria.jsonl agenda.json google-*.json *.log`.
- [ ] **Step 2: Teste que falha** em `tests/config.test.ts`:

```ts
test("padrões", () => {
  const c = carregarConfig({ URL_PUBLICA: "https://agenda.exemplo.com" });
  expect(c.porta).toBe(8787); expect(c.adaptador).toBe("sessao");
  expect(c.oauth).toBeNull(); expect(c.espelho).toBeNull(); expect(c.aviso).toBeNull();
});
test("URL_PUBLICA ausente é erro com o nome da variável", () => {
  expect(() => carregarConfig({})).toThrow(/URL_PUBLICA/);
});
test("OAUTH pela metade é erro", () => {
  expect(() => carregarConfig({ URL_PUBLICA: "https://a.b", OAUTH_EMISSOR: "https://x.y" })).toThrow(/OAUTH_AUDIENCIA/);
});
```

- [ ] **Step 3:** Rodar `npx vitest run tests/config.test.ts` — esperado: FALHA (módulo inexistente).
- [ ] **Step 4:** Implementar `carregarConfig` em `src/config.ts`. Não lê arquivo `.env` sozinho; o systemd injeta as variáveis.
- [ ] **Step 5:** Rodar de novo — esperado: PASSA.
- [ ] **Step 6:** `scripts/sondar-consultas.mjs`: baseado em `legado/sondar.mjs`, abre `./perfil` **com janela** (`headless: false`), navega para `https://docplanner.doctoralia.com.br/#/calendar-clinic/day` e, até a janela ser fechada, imprime para cada pedido cuja URL contenha `/api/schedules`, `/api/v3/schedules`, `/api/patients`, `/api/rooms` ou `/api/facilities`: método, URL completa com parâmetros, e as **chaves** do corpo JSON (nunca os valores, nunca o cabeçalho `authorization`). No início imprime a instrução: "Abra o formulário de nova consulta, escolha um profissional e um serviço, digite um nome no campo de paciente e feche a janela."
- [ ] **Step 7:** Commit `Scaffold project, config loader and probe script`.

### Tarefa 2: Tipos do domínio e adaptador falso

**Files:**
- Create: `src/agenda/tipos.ts`, `src/agenda/falso.ts`
- Test: `tests/falso.test.ts`

**Interfaces:**
- Produces:

```ts
export type CodigoErro = "HORARIO_OCUPADO" | "SESSAO_EXPIRADA" | "SEM_PERMISSAO"
  | "CODIGO_EXPIRADO" | "DOCTORALIA_FORA" | "ENTRADA_INVALIDA" | "NAO_ENCONTRADO";
export class ErroAgenda extends Error { constructor(public codigo: CodigoErro, mensagem: string) }

export interface Profissional {       // uma agenda do Doctoralia = profissional numa unidade
  agendaId: number; nome: string; especialidade: string | null;
  unidade: string; unidadeId: number; teleconsulta: boolean;
}
export interface Servico { id: number; nome: string; duracaoMin: number; preco: number | null }
export interface HorarioLivre { agendaId: number; inicio: string; fim: string }
export interface Consulta {
  id: number; inicio: string; fim: string; agendaId: number; profissional: string;
  paciente: string; servico: string | null; convenio: string | null;
  status: number; primeiraVez: boolean; sala: string | null;
}
export interface Bloqueio { id: number; inicio: string; fim: string; diaInteiro: boolean; agendaIds: number[]; motivo: string | null }
export interface Paciente { id: number; nome: string; telefone: string | null }
export interface EstadoAcesso { ok: boolean; adaptador: string; ultimaLeitura: string | null }

export interface Agenda {
  listarProfissionais(): Promise<Profissional[]>;
  listarServicos(agendaId: number): Promise<Servico[]>;
  horariosLivres(p: { agendaId: number; servicoId: number; de: string; ate: string }): Promise<HorarioLivre[]>; // de/ate: AAAA-MM-DD, inclusivos
  consultas(p: { de: string; ate: string; agendaId?: number }): Promise<{ consultas: Consulta[]; bloqueios: Bloqueio[] }>;
  buscarPaciente(termo: string): Promise<Paciente[]>;
  estado(): Promise<EstadoAcesso>;
}
```

- `criarAgendaFalsa(dados?: Partial<DadosFalsos>): Agenda & { chamadas: string[]; falharCom(e: ErroAgenda | null): void }` — `chamadas` recebe o nome de cada método chamado; `falharCom` faz todos os métodos rejeitarem com o erro até receber `null`.

- [ ] **Step 1: Teste que falha:** agenda falsa com 2 profissionais e 3 horários devolve exatamente o que recebeu; `listarServicos(999)` rejeita com `codigo === "NAO_ENCONTRADO"`; depois de `falharCom(new ErroAgenda("SESSAO_EXPIRADA","x"))`, `estado()` rejeita com esse código; `chamadas` registra a ordem.
- [ ] **Step 2:** Rodar `npx vitest run tests/falso.test.ts` — FALHA.
- [ ] **Step 3:** Implementar os dois arquivos.
- [ ] **Step 4:** Rodar — PASSA.
- [ ] **Step 5:** Commit `Add domain types, Agenda interface and in-memory fake`.

### Tarefa 3: Catálogo de operações

**Files:**
- Create: `src/operacoes.ts`
- Test: `tests/operacoes.test.ts`

**Interfaces:**
- Consumes: `Agenda`, `ErroAgenda` (Tarefa 2)
- Produces:

```ts
export type Nivel = 1 | 2 | 3;
export interface Operacao<E = unknown> {
  nome: string; nivel: Nivel; descricao: string;
  entrada: z.ZodType<E>;                       // zod/v4
  executar(agenda: Agenda, entrada: E, agora: Date): Promise<unknown>;
}
export const OPERACOES: readonly Operacao[];
export function operacoesPara(nivel: Nivel): Operacao[];           // as de nível <= nivel
export async function executarOperacao(nome: string, nivel: Nivel, entradaCrua: unknown,
  agenda: Agenda, agora?: Date): Promise<unknown>;                  // valida nível e entrada, depois executa
```

Operações e níveis (nomes exatos):

| nome | nível | entrada |
|---|---|---|
| `listar_profissionais` | 1 | `{}` |
| `listar_servicos` | 1 | `{ agenda_id: number }` |
| `buscar_horarios_livres` | 1 | `{ agenda_id: number, servico_id: number, de: "AAAA-MM-DD", ate: "AAAA-MM-DD" }` |
| `estado_do_acesso` | 1 | `{}` |
| `listar_consultas` | 2 | `{ de, ate, agenda_id?: number }` |
| `buscar_paciente` | 2 | `{ termo: string }` (mínimo 3 caracteres) |

- [ ] **Step 1: Testes que falham** (todos com a agenda falsa e `agora = new Date("2026-12-18T10:00:00")`):

```ts
test("nível 1 não enxerga operações de nível 2", () => {
  expect(operacoesPara(1).map(o => o.nome)).toEqual(
    ["listar_profissionais","listar_servicos","buscar_horarios_livres","estado_do_acesso"]);
});
test("nível insuficiente → SEM_PERMISSAO, sem chamar a agenda", async () => {
  await expect(executarOperacao("buscar_paciente", 1, { termo: "maria" }, falsa, agora))
    .rejects.toMatchObject({ codigo: "SEM_PERMISSAO" });
  expect(falsa.chamadas).toEqual([]);
});
test.each([
  [{ de: "2026-12-20", ate: "2026-12-19" }, /fim.*antes/i],
  [{ de: "2026-12-18", ate: "2027-01-02" }, /14 dias/],
  [{ de: "2026-12-17", ate: "2026-12-18" }, /passado/i],
  [{ de: "18/12/2026", ate: "2026-12-19" }, /AAAA-MM-DD/],
])("período inválido %j → ENTRADA_INVALIDA", async (periodo, msg) => {
  await expect(executarOperacao("buscar_horarios_livres", 1,
    { agenda_id: 1, servico_id: 1, ...periodo }, falsa, agora))
    .rejects.toMatchObject({ codigo: "ENTRADA_INVALIDA", message: expect.stringMatching(msg) });
  expect(falsa.chamadas).toEqual([]);
});
test("operação inexistente → NAO_ENCONTRADO", ...);
test("listar_consultas com 32 dias → ENTRADA_INVALIDA com '31 dias'", ...);
test("buscar_horarios_livres devolve { horarios: HorarioLivre[] } sem nenhum campo de paciente", ...);
```

- [ ] **Step 2:** Rodar `npx vitest run tests/operacoes.test.ts` — FALHA.
- [ ] **Step 3:** Implementar. "Hoje" é calculado de `agora` em `America/Sao_Paulo`. `listar_consultas` aceita `de` no passado (é consulta de histórico); `buscar_horarios_livres` não.
- [ ] **Step 4:** Rodar — PASSA.
- [ ] **Step 5:** Commit `Add operation catalog with permission levels and input validation`.

### Tarefa 4: Proteção (fila e cache)

**Files:**
- Create: `src/agenda/protecao.ts`
- Test: `tests/protecao.test.ts`

**Interfaces:**
- Consumes: `Agenda` (Tarefa 2)
- Produces: `comProtecao(agenda: Agenda, opcoes?: { intervaloMs?: number; relogio?: () => number; esperar?: (ms: number) => Promise<void> }): Agenda`

Valores fixos: 1 pedido por vez; 500 ms entre inícios; cache de 30 s para `horariosLivres` e `consultas`; 10 min para `listarProfissionais` e `listarServicos`; `buscarPaciente` e `estado` sem cache. A chave do cache é método + argumentos.

- [ ] **Step 1: Testes que falham** (relógio e espera falsos):
  - duas chamadas iguais a `horariosLivres` em 10 s → a agenda de baixo é chamada 1 vez; depois de 31 s → 2 vezes;
  - três chamadas diferentes disparadas juntas → inícios em t=0, 500, 1000 ms, nunca duas em andamento;
  - **Review Focus 1:** uma chamada que rejeita com `SESSAO_EXPIRADA` não fica em cache, e **esvazia todo o cache**: a chamada seguinte igual a uma que estava em cache volta a chamar a agenda de baixo.
- [ ] **Step 2:** Rodar `npx vitest run tests/protecao.test.ts` — FALHA.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rodar — PASSA.
- [ ] **Step 5:** Commit `Add rate limiting and short cache around Agenda`.

### Tarefa 5: Adaptador de sessão — mapeamento

**Files:**
- Create: `src/agenda/sessao/mapear.ts`, `tests/fixtures/{agendas,servicos,horarios,eventos,pacientes}.json`
- Test: `tests/mapear.test.ts`

**Interfaces:**
- Consumes: tipos (Tarefa 2)
- Produces: `mapearProfissionais(json: unknown): Profissional[]`, `mapearServicos(json): Servico[]`, `mapearHorarios(json, agora: Date): HorarioLivre[]`, `mapearEventos(json): { consultas: Consulta[]; bloqueios: Bloqueio[] }`, `mapearPacientes(json): Paciente[]`

Formatos de origem (da captura; só os campos usados):

- **agendas** — `GET /api/schedules/for-booking` → lista de `{ id, userFullName, displayName, facilityId, facilityName, isVirtual, active }`. `Profissional`: `agendaId=id`, `nome=userFullName`, `unidade=facilityName`, `unidadeId=facilityId`, `teleconsulta=isVirtual`, `especialidade=null`. Agendas com `active: false` ficam de fora.
- **serviços** — `GET /api/v3/schedules/{id}/services` → lista de `{ id, name, duration, price }`. `duracaoMin=duration`; `preco=null` quando `price` é 0 ou ausente.
- **horários** — `GET /api/schedules/{id}/slots` → `{ days: [{ date, freeSlots: [{ scheduleId, slots: [{ start, end, isBusy, busyState }] }] }] }`.
- **eventos** — `POST /api/calendarevents` → `{ schedules: {…}, appointments: [...], blocks: [...] }`; o mapeamento campo a campo está em `legado/ler-agenda.mjs` (linhas que montam `consultas` e `bloqueios`) e é copiado igual, incluindo o filtro `!a.fake`. `observacoes` **não** é mapeado.
- **pacientes** — `GET /api/patients/search` → lista de `{ id, firstName, lastName, phone, … }`. Só `id`, nome completo e telefone saem; e-mail, documento e nascimento são descartados.

- [ ] **Step 1:** Escrever as cinco fixtures à mão, com dados fictícios, nos formatos acima: 3 agendas (uma inativa, uma virtual), 2 serviços, 1 dia com 4 horários (um `isBusy: true`, um às 09:00 de "hoje"), 2 consultas (uma `fake: true`) e 1 bloqueio, 2 pacientes.
- [ ] **Step 2: Testes que falham**, com `agora = new Date("2026-12-18T10:00:00")` e o dia da fixture em 2026-12-18:
  - profissionais: 2 itens, o virtual com `teleconsulta: true`;
  - **Review Focus 2:** horários: só os 2 livres e futuros (sai o `isBusy` e sai o das 09:00);
  - eventos: 1 consulta (a `fake` some), sem a chave `observacoes`;
  - pacientes: cada item tem exatamente as chaves `id`, `nome`, `telefone`;
  - **Review Focus 5:** para cada função, `mapearX("<html>")`, `mapearX(null)` e `mapearX({})` lançam `ErroAgenda` `DOCTORALIA_FORA` com mensagem "o Doctoralia respondeu num formato inesperado (<nome do pedido>)"; lista vazia válida (`[]` ou `{ days: [] }`) devolve `[]` sem erro.
- [ ] **Step 3:** Rodar `npx vitest run tests/mapear.test.ts` — FALHA.
- [ ] **Step 4:** Implementar, validando o formato de entrada com esquemas zod que aceitam campos a mais.
- [ ] **Step 5:** Rodar — PASSA.
- [ ] **Step 6:** Commit `Map Doctoralia responses to domain types`.

### Tarefa 6: Adaptador de sessão — navegador e pedidos

**Depende da saída da sondagem (Tarefa 0)** para os parâmetros de URL de horários e de busca de paciente. Se ela não tiver chegado, pare aqui e peça; não adivinhe os parâmetros.

**Files:**
- Create: `src/agenda/sessao/navegador.ts`, `src/agenda/sessao/adaptador.ts`
- Test: `tests/adaptador-sessao.test.ts`

**Interfaces:**
- Consumes: funções de `mapear.ts` (Tarefa 5)
- Produces:

```ts
export interface Navegador {
  pedir(metodo: "GET" | "POST", caminho: string, opcoes?: { consulta?: Record<string, string>; corpo?: unknown }): Promise<unknown>; // JSON já lido
  fechar(): Promise<void>;
}
export function abrirNavegador(pastaPerfil: string): Navegador;      // preguiçoso: só abre o Chrome no primeiro pedir()
export function criarAgendaSessao(nav: Navegador, relogio?: () => Date): Agenda;
```

Comportamento de `navegador.ts` (porte de `legado/ler-agenda.mjs`, com uma diferença: o Chrome fica aberto):
- No primeiro `pedir`, abre `launchPersistentContext(pastaPerfil, { channel: "chrome", headless: true, locale: "pt-BR" })`, navega para `https://docplanner.doctoralia.com.br/#/calendar-clinic/day` e espera, por até 45 s, o pedido da própria página a `/api/calendarevents`; guarda dele os cabeçalhos listados em `manter` no legado.
- `pedir` usa `context.request` com esses cabeçalhos, base `https://docplanner.doctoralia.com.br`.
- Resposta 401 ou 403, ou o pedido da página não aparecer em 45 s: descarta os cabeçalhos guardados, recarrega a página **uma vez** e tenta de novo; se falhar de novo, lança `ErroAgenda("SESSAO_EXPIRADA", "A agenda está indisponível no momento; a equipe foi avisada.")`.
- Resposta 5xx, tempo esgotado (30 s) ou corpo que não é JSON: `ErroAgenda("DOCTORALIA_FORA", "O Doctoralia não respondeu; tente de novo em alguns minutos.")`.
- Remove `SingletonLock`, `SingletonSocket`, `SingletonCookie` do perfil antes de abrir, como o legado.

- [ ] **Step 1: Testes que falham** em `tests/adaptador-sessao.test.ts`, com um `Navegador` falso que devolve as fixtures da Tarefa 5 e registra as chamadas:
  - `listarProfissionais()` chama `GET /api/schedules/for-booking`;
  - `listarServicos(7)` chama `GET /api/v3/schedules/7/services`;
  - `horariosLivres({ agendaId: 7, servicoId: 2, de, ate })` chama `GET /api/schedules/7/slots` com os parâmetros que a sondagem mostrou;
  - `consultas({ de: "2026-12-18", ate: "2026-12-20" })` chama `POST /api/calendarevents` com corpo `{ from: "2026-12-18", to: "2026-12-20T23:59:59", schedules: [] }`; com `agendaId: 7`, `schedules: [7]`;
  - `estado()` devolve `{ ok: true, adaptador: "sessao", ultimaLeitura }` com a hora do último pedido bem-sucedido, e `ok: false` depois de um `SESSAO_EXPIRADA`, **sem lançar**;
  - **Review Focus 1 e 5:** quando o navegador falso rejeita com `SESSAO_EXPIRADA` ou devolve `"<html>"`, o erro chega a quem chamou com o mesmo código (`SESSAO_EXPIRADA`, `DOCTORALIA_FORA`).
- [ ] **Step 2:** Rodar `npx vitest run tests/adaptador-sessao.test.ts` — FALHA.
- [ ] **Step 3:** Implementar `adaptador.ts` e `navegador.ts`.
- [ ] **Step 4:** Rodar — PASSA.
- [ ] **Step 5: Verificação manual** (precisa da sessão viva; se o implementador não tem acesso, registre como pendente para o dono): `PASTA_PERFIL=./perfil npx tsx scripts/ler-uma-vez.ts` (script de 15 linhas criado neste passo) imprime **só contagens**: número de profissionais, de serviços do primeiro, de horários livres nos próximos 7 dias e de consultas. Esperado: números maiores que zero e nenhum nome impresso.
- [ ] **Step 6:** Commit `Add browser-session adapter for Doctoralia Pro`.

### Tarefa 7: Credenciais e permissões

**Files:**
- Create: `src/permissoes.ts`, `credenciais.exemplo.json`
- Test: `tests/permissoes.test.ts`

**Interfaces:**
- Consumes: `Nivel` (Tarefa 3), `Config` (Tarefa 1)
- Produces:

```ts
export interface Identidade { id: string; nivel: Nivel; via: "chave" | "oauth" }
export interface Verificador { verificar(tokenPortador: string): Promise<Identidade | null> }
export function criarVerificador(arq: ArquivoCredenciais, oauth: Config["oauth"],
  buscarChaves?: Parameters<typeof jwtVerify>[1]): Verificador;
export function gerarChave(): { chave: string; sha256: string };   // chave = "agd_" + 32 bytes em base64url
```

Formato de `credenciais.json`:

```json
{
  "chaves": [{ "id": "tawany", "sha256": "<hex>", "nivel": 1 }],
  "emails": { "dono@exemplo.com": 3 }
}
```

- Token que começa com `agd_`: compara o SHA-256 com `chaves` em tempo constante.
- Qualquer outro token, se `oauth` não for nulo: verifica como JWT com `jose` (emissor, audiência, validade, chaves públicas do emissor); o nível vem de `emails[claim "email"]`; e-mail fora da lista → `null`.

- [ ] **Step 1: Testes que falham:** chave válida → identidade com o nível certo; chave errada → `null`; JWT assinado por chave de teste com e-mail na lista → identidade `via: "oauth"`; e-mail fora da lista, token vencido, audiência errada → `null`; `oauth: null` e token JWT → `null`; `gerarChave()` devolve chave cujo SHA-256 confere.
- [ ] **Step 2:** Rodar `npx vitest run tests/permissoes.test.ts` — FALHA.
- [ ] **Step 3:** Implementar. Acrescentar o script `npm run gerar-chave -- <id> <nivel>`, que imprime a chave uma vez e a linha JSON para colar em `credenciais.json`.
- [ ] **Step 4:** Rodar — PASSA.
- [ ] **Step 5:** Commit `Add API-key and OAuth credential verification with levels`.

### Tarefa 8: Auditoria

**Files:**
- Create: `src/auditoria.ts`
- Test: `tests/auditoria.test.ts`

**Interfaces:**
- Produces: `type Auditoria = ReturnType<typeof criarAuditoria>` e `criarAuditoria(arquivo: string): { registrar(r: { quem: string; porta: "mcp" | "http"; operacao: string; resultado: "ok" | CodigoErro; ms: number; agendaId?: number }): void }` — uma linha JSON por chamada, com `quando` (ISO) acrescentado.

- [ ] **Step 1: Teste que falha:** duas chamadas geram duas linhas JSON válidas com as chaves `quando, quem, porta, operacao, resultado, ms`; o tipo do parâmetro **não aceita** campo de entrada livre (teste de tipo com `// @ts-expect-error` ao passar `termo`).
- [ ] **Step 2:** Rodar — FALHA. **Step 3:** Implementar com `appendFile`. **Step 4:** Rodar — PASSA.
- [ ] **Step 5:** Commit `Add audit log without patient data`.

### Tarefa 9: Porta MCP

**Files:**
- Create: `src/portas/mcp.ts`
- Test: `tests/porta-mcp.test.ts`

**Interfaces:**
- Consumes: `operacoesPara`, `executarOperacao` (Tarefa 3), `Identidade` (Tarefa 7), auditoria (Tarefa 8)
- Produces: `criarFabricaMcp(dep: { agenda: Agenda; auditoria: Auditoria }): (identidade: Identidade) => McpServer`

- Um `McpServer` novo por pedido (modo sem estado), nome `agenda-doctoralia`.
- Registra com `registerTool` só as operações de `operacoesPara(identidade.nivel)`; `inputSchema` é o `entrada` da operação; `description` é a `descricao`.
- Sucesso: `content: [{ type: "text", text: JSON.stringify(resultado) }]` e `structuredContent: resultado`.
- `ErroAgenda`: `isError: true` e texto `"<CODIGO>: <mensagem>"`. Qualquer outro erro: `isError: true`, texto `"DOCTORALIA_FORA: erro inesperado"`, e o erro original vai para `console.error` sem a entrada.
- Toda chamada é registrada na auditoria.

- [ ] **Step 1: Testes que falham**, ligando um cliente MCP do SDK ao servidor por transporte em memória:
  - **Review Focus 3:** identidade nível 1 → `listTools` devolve exatamente os 4 nomes de nível 1; nível 2 → 6 nomes;
  - `callTool("buscar_horarios_livres", …)` devolve `structuredContent.horarios` igual ao da agenda falsa;
  - agenda falsa com `falharCom(SESSAO_EXPIRADA)` → `isError: true` e texto começando por `SESSAO_EXPIRADA:`;
  - uma linha de auditoria por chamada, com `porta: "mcp"`.
- [ ] **Step 2:** Rodar `npx vitest run tests/porta-mcp.test.ts` — FALHA.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rodar — PASSA.
- [ ] **Step 5:** Commit `Expose operations as MCP tools filtered by level`.

### Tarefa 10: Porta HTTP

**Files:**
- Create: `src/portas/http.ts`
- Test: `tests/porta-http.test.ts`

**Interfaces:**
- Consumes: as mesmas da Tarefa 9
- Produces: `criarRotasHttp(dep: { agenda: Agenda; auditoria: Auditoria; verificador: Verificador }): express.Router`

Rotas:
- `GET /saude` — sem autenticação, `200 { "ok": true }`. Não toca no Doctoralia.
- `GET /api/v1/operacoes` — autenticada; lista `{ nome, descricao, entrada }` (JSON Schema) das operações do nível da credencial.
- `POST /api/v1/:operacao` — autenticada; corpo JSON é a entrada.

Autenticação: cabeçalho `Authorization: Bearer <token>`. Respostas: `200 { ok: true, dados }`; erro `{ ok: false, erro: { codigo, mensagem } }` com status `401` (sem token ou inválido, código `SEM_PERMISSAO`), `403` (`SEM_PERMISSAO`), `400` (`ENTRADA_INVALIDA`), `404` (`NAO_ENCONTRADO`), `503` (`SESSAO_EXPIRADA`, `DOCTORALIA_FORA`).

- [ ] **Step 1: Testes que falham** (com `supertest`): cada linha da tabela de status acima; **Review Focus 3:** chave nível 1 em `POST /api/v1/buscar_paciente` → 403 e agenda falsa sem chamadas; `GET /api/v1/operacoes` com nível 1 lista 4; corpo que não é JSON → 400.
- [ ] **Step 2:** Rodar `npx vitest run tests/porta-http.test.ts` — FALHA.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rodar — PASSA.
- [ ] **Step 5:** Commit `Expose operations over plain HTTP JSON`.

### Tarefa 11: Aviso de sessão caída

**Files:**
- Create: `src/avisos.ts`
- Test: `tests/avisos.test.ts`

**Interfaces:**
- Produces: `criarAvisador(config: Config["aviso"], enviar?: (assunto: string, texto: string) => Promise<void>, relogio?: () => number): { sessaoCaiu(): Promise<void>; sessaoVoltou(): void }` e `comAviso(agenda: Agenda, avisador): Agenda`, que chama `sessaoCaiu()` quando qualquer método rejeita com `SESSAO_EXPIRADA` e `sessaoVoltou()` em qualquer sucesso.

Assunto e texto: os de `legado/rodar.sh` para o caso `SESSAO_EXPIRADA`, trocando "a cópia da agenda … parou" por "a agenda dos agentes e a cópia para o Google Calendar pararam". Envio por SMTP do Gmail, como `legado/avisar.mjs`.

- [ ] **Step 1: Testes que falham** (**Review Focus 1**): três falhas `SESSAO_EXPIRADA` em 1 hora → 1 envio; outra depois de 6 h e 1 min → 2 envios; `sessaoVoltou()` zera a contagem, e a falha seguinte envia de novo; `config` nulo → nenhum envio e nenhum erro; falha no envio não vira rejeição da operação.
- [ ] **Step 2:** Rodar — FALHA. **Step 3:** Implementar. **Step 4:** Rodar — PASSA.
- [ ] **Step 5:** Commit `Email the team when the Doctoralia session expires`.

### Tarefa 12: Espelho no Google Calendar

**Files:**
- Create: `src/espelho/google.ts`
- Test: `tests/espelho.test.ts`

**Interfaces:**
- Consumes: `Agenda`, `Consulta`, `Bloqueio`
- Produces:

```ts
export function planejar(desejado: { consultas: Consulta[]; bloqueios: Bloqueio[]; nomes: Record<number, string> },
  existentes: EventoGoogle[]): { criar: EventoGoogle[]; atualizar: [string, EventoGoogle][]; apagar: string[] };
export async function espelhar(agenda: Agenda, calendario: ClienteCalendario, cfg: { calendarioId: string; dias: number }, agora?: Date): Promise<{ criar: number; atualizar: number; apagar: number }>;
```

Porte direto de `legado/sincronizar.mjs`: mesmo título, descrição, cores por sobrenome, `extendedProperties.private.doctoraliaId` (`c<id>` e `b<id>`), mesma regra de `mudou`. Diferenças: lê pela interface `Agenda` em vez de abrir o Chrome; a tabela de cores e os códigos de status cancelado vêm de `Config` (variáveis `CORES_JSON`, `STATUS_CANCELADA`, acrescentadas a `src/config.ts` nesta tarefa).

- [ ] **Step 1: Testes que falham** para `planejar`: evento novo → `criar`; mesmo `doctoraliaId` com horário diferente → `atualizar`; `doctoraliaId` que sumiu → `apagar`; evento do Google **sem** `doctoraliaId` (criado à mão) nunca é apagado; rodar duas vezes com o mesmo estado → tudo vazio; consulta com status em `STATUS_CANCELADA` → não é criada e, se existia, é apagada.
- [ ] **Step 2:** `espelhar` quando a agenda rejeita com `SESSAO_EXPIRADA`: o erro sobe e **nenhuma** chamada de escrita é feita no calendário (não apaga tudo porque a leitura falhou).
- [ ] **Step 3:** Rodar `npx vitest run tests/espelho.test.ts` — FALHA.
- [ ] **Step 4:** Implementar.
- [ ] **Step 5:** Rodar — PASSA.
- [ ] **Step 6:** Commit `Port the Google Calendar mirror onto the Agenda interface`.

### Tarefa 13: Servidor

**Files:**
- Create: `src/servidor.ts`
- Test: `tests/servidor.test.ts`

**Interfaces:**
- Consumes: tudo acima
- Produces: `criarApp(config: Config, agenda: Agenda): express.Express` e, quando executado, o processo que escuta em `127.0.0.1:<porta>`.

- Monta a agenda como `comAviso(comProtecao(adaptador), avisador)`.
- `POST|GET|DELETE /mcp`: autenticado pelo `Verificador`; sem token ou token inválido → 401 com o cabeçalho `WWW-Authenticate` apontando para os metadados de recurso protegido; com `config.oauth`, publica esses metadados (RFC 9728) pelo roteador de metadados do SDK, com o emissor configurado.
- Rotas da Tarefa 10 no mesmo app.
- Se `config.espelho` existir: roda `espelhar` ao iniciar e a cada 15 min, nunca duas execuções sobrepostas; uma falha é registrada e não derruba o processo.
- `SIGTERM`: para o temporizador, fecha o navegador, encerra.

- [ ] **Step 1: Testes que falham** com `criarApp(config, agendaFalsa)`: `GET /saude` → 200; `POST /mcp` sem token → 401 com `WWW-Authenticate`; `initialize` + `tools/list` por HTTP com chave de nível 1 → 4 ferramentas; `POST /api/v1/listar_profissionais` com a mesma chave → 200.
- [ ] **Step 2:** Rodar `npx vitest run tests/servidor.test.ts` — FALHA.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rodar `npm test` — todos os arquivos PASSAM; `npm run build` sem erros.
- [ ] **Step 5:** Commit `Wire the server: MCP endpoint, HTTP API, mirror timer`.

### Tarefa 14: Publicação na VPS

**Files:**
- Create: `deploy/agenda.service`, `deploy/Caddyfile`, `scripts/relogar-daqui.sh`, `scripts/relogar-assistido.mjs`, `docs/publicacao.md`

- [ ] **Step 1:** `deploy/agenda.service`: usuário `robo`, `WorkingDirectory=/home/robo/mcp-agendamento`, `EnvironmentFile=/home/robo/mcp-agendamento/.env`, `ExecStart=/usr/bin/node dist/servidor.js`, `Restart=on-failure`, `RestartSec=10`.
- [ ] **Step 2:** `deploy/Caddyfile`: `agenda.dermatocopacabana.com.br { reverse_proxy 127.0.0.1:8787 }`. Se a VPS já usa outro proxy (o CRM está nela), `docs/publicacao.md` traz o bloco equivalente para nginx; o dono usa o que já existe.
- [ ] **Step 3:** Portar `relogar-daqui.sh` e `relogar-assistido.mjs` de `legado/`. Mudanças: `VPS` é obrigatória (sem valor padrão); o destino é `/home/robo/mcp-agendamento`; antes de copiar o perfil roda `ssh "$VPS" sudo systemctl stop agenda`, depois `sudo systemctl start agenda`; o teste final é `curl -fsS -H "Authorization: Bearer $CHAVE_TESTE" https://agenda.dermatocopacabana.com.br/api/v1/estado_do_acesso` e espera `"ok":true` dentro de `dados`.
- [ ] **Step 4:** `docs/publicacao.md`, em ordem, cada passo com o comando e o resultado esperado:
  1. instalar Node 22 e Google Chrome na VPS;
  2. clonar o repositório em `/home/robo/mcp-agendamento`, `npm ci && npm run build`;
  3. criar `.env` a partir de `.env.exemplo` e `credenciais.json` com `npm run gerar-chave`;
  4. copiar `perfil/` e os dois arquivos `google-*.json` da pasta antiga `/home/robo/doctoralia-sync`;
  5. **desligar o robô antigo**: remover a linha do `rodar.sh` do `crontab -e` do usuário `robo` (dois processos não podem usar o mesmo perfil);
  6. instalar e iniciar o serviço; `curl http://127.0.0.1:8787/saude` → `{"ok":true}`;
  7. configurar o proxy e conferir `https://agenda.dermatocopacabana.com.br/saude`;
  8. chamar `estado_do_acesso` e `listar_profissionais` com uma chave;
  9. conferir no Google Calendar que o espelho rodou (linha `espelho: criar 0, atualizar 0, apagar 0` no `journalctl -u agenda`);
  10. como voltar atrás: parar o serviço e repor a linha do cron.
- [ ] **Step 5:** Commit `Add deployment files, re-login scripts and publishing guide`.

### Tarefa 15: Guia de conexão dos agentes

**Files:**
- Create: `docs/conectar-agentes.md`

- [ ] **Step 1:** Escrever, com um bloco por agente:
  - **Claude (claude.ai e aplicativos) e ChatGPT:** conector remoto com a URL `https://agenda.dermatocopacabana.com.br/mcp`; exigem login OAuth. O servidor só **verifica** tokens; quem emite é um provedor externo. O guia lista o que o provedor precisa oferecer (emitir tokens JWT com a claim `email`, publicar as chaves públicas, aceitar o registro de clientes que Claude e ChatGPT fazem) e manda conferir esses três pontos na documentação atual do provedor escolhido antes de contratar. Depois: preencher `OAUTH_EMISSOR`, `OAUTH_AUDIENCIA` e os e-mails em `credenciais.json`.
  - **Claude Code, Muse e outros clientes MCP com cabeçalho:** URL `/mcp` e cabeçalho `Authorization: Bearer agd_…`. Para cada cliente, o guia manda conferir na documentação dele como se configura um servidor MCP remoto com cabeçalho.
  - **CRM (Tawany) e qualquer sistema que só faz HTTP:** `GET /api/v1/operacoes` para descobrir, `POST /api/v1/<operacao>` para chamar, com exemplos `curl` de `listar_profissionais` e `buscar_horarios_livres` e um exemplo de resposta de erro.
  - Tabela de níveis e a recomendação do desenho: Tawany com chave de nível 1.
- [ ] **Step 2:** Commit `Document how to connect each agent`.

---

## Depois deste plano

- **Etapa 2 — escrita.** Precisa: uma agenda de teste no Doctoralia e uma pessoa da clínica que marque, remarque e cancele uma consulta de teste com `scripts/sondar-consultas.mjs` ampliado para registrar pedidos `POST/PUT/DELETE` (método, URL, chaves e valores do corpo, com os dados do paciente fictício). O plano dela acrescenta `criarConsulta`, `alterarConsulta`, `cancelarConsulta` e `criarPaciente` à interface `Agenda`, as operações `preparar_*` e `confirmar_operacao` de nível 3, e o espelho imediato depois de uma escrita.
- **Etapa 3 — Tawany.** Precisa: saber como o CRM cadastra uma ferramenta externa. O trabalho é configurar a chamada HTTP no CRM e ajustar o prompt (hoje ele diz "você não tem acesso à agenda").
- **Etapa 4 — API oficial.** Precisa: as credenciais de integração da Doctoralia. O plano dela é um terceiro adaptador da interface `Agenda` e a troca de `ADAPTADOR`.
