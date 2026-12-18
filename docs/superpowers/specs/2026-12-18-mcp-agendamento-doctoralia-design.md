# MCP de agendamento Doctoralia — desenho

Data: 2026-12-18 · Estado: aprovado para planejamento

## Intenção

A clínica usa o Doctoralia Pro como agenda oficial. Hoje um robô (`doctoralia-sync`)
copia essa agenda para um calendário Google a cada 15 minutos, só leitura. A atendente
de IA do CRM (Tawany) não enxerga a agenda: ela anota a preferência do paciente e passa
para a recepção.

Queremos um servidor MCP que dê a qualquer agente (Claude, ChatGPT, Muse, a Tawany e
outros) acesso à agenda real: ver horários livres e marcar, remarcar e cancelar
consultas no Doctoralia. O Google Calendar deixa de ser o centro e vira um espelho.

Por quê: tirar da recepção o vai e vem de "qual horário tem?", responder o paciente na
hora com horário real e permitir que o dono da clínica opere a agenda por conversa.

## Objetivos

1. Um único servidor remoto com duas portas, MCP e HTTP simples (JSON), utilizável por
   Claude, ChatGPT, Muse e agentes que só sabem fazer chamadas HTTP com uma chave.
2. Leitura: profissionais, unidades, serviços, horários livres, consultas marcadas.
3. Escrita: marcar, remarcar e cancelar, sempre em duas etapas (preparar e confirmar).
4. A peça que fala com o Doctoralia é trocável: começa pela sessão de navegador que já
   funciona e passa para a API oficial da Docplanner quando a clínica tiver acesso,
   sem mudar as ferramentas que os agentes enxergam.
5. O espelho no Google Calendar continua funcionando e é atualizado logo após uma
   escrita.

## Fora do escopo

- Agendamento público direto pelo paciente (site, widget). Quem usa o MCP são agentes
  da clínica.
- Pagamentos, links de pagamento, prontuário, mensagens do Doctoralia.
- Atender várias clínicas (é um servidor de uma clínica só).
- Automatizar o login do Doctoralia. A verificação anti-robô continua exigindo uma
  pessoa, como hoje.
- Reescrever o prompt da Tawany ou configurar o CRM. O MCP entrega as ferramentas; a
  ligação com o CRM é uma etapa posterior, descrita em "Ligações".

## O que seria um fracasso mesmo funcionando

- Duas consultas no mesmo horário, ou consulta marcada duas vezes por repetição.
- Um agente dizer "marquei" sem a consulta existir no Doctoralia.
- Vazar dado de paciente para um agente que só precisava de horários livres, ou em
  registros.
- A conta da clínica no Doctoralia ser bloqueada por excesso de pedidos automáticos.
- Credenciais, sessão do navegador ou dados de paciente irem para o repositório.

## Restrições

- O acesso atual é pela sessão do navegador do robô e pela interface interna do
  Doctoralia Pro (`docplanner.doctoralia.com.br/api/...`). Ela não é documentada, pode
  mudar sem aviso e a sessão expira; relogar exige uma pessoa.
- Da interface interna já se conhecem os pedidos de leitura: agenda
  (`POST /api/calendarevents`), agendas e unidades (`/api/schedules`,
  `/api/schedules/for-booking`, `/api/facilities`), serviços
  (`/api/v3/schedules/{id}/services`), horários livres (`/api/schedules/{id}/slots`),
  salas (`/api/rooms/availability`) e busca de paciente (`/api/patients/search`).
  **O pedido que cria, altera ou cancela consulta nunca foi capturado.**
- O Doctoralia manda hora local sem fuso; tudo é tratado em `America/Sao_Paulo`.
- LGPD: dado de saúde. Mínimo necessário por ferramenta e por credencial.
- O código existente é Node (módulos ES) com Playwright e `googleapis`.

## Caminhos considerados

| Caminho | Como acessa | A favor | Contra |
|---|---|---|---|
| A. API oficial | Credenciais de integração da Docplanner | Estável, feita para isso, com avisos de mudança | Depende de aprovação e prazo da Doctoralia |
| B. Sessão atual | Sessão de navegador salva + interface interna | Leitura já pronta, começa hoje | Sessão cai, interface muda, escrita pode ferir os termos de uso |
| C. Híbrido | B agora, atrás de uma peça trocável por A | Valor cedo sem ficar preso a B | Um pouco mais de desenho |

**Escolhido: C**, pelo dono da clínica em 2026-12-18.

## Desenho

### Partes

```
Agentes (Claude, ChatGPT, Muse, Tawany, ...)
        │  MCP por HTTP (Streamable HTTP)
┌───────▼──────────────────────────────────────────┐
│ Servidor MCP                                     │
│  • autenticação e permissões por credencial      │
│  • ferramentas (leitura / escrita em 2 etapas)   │
│  • registro de auditoria                         │
│  • limite de pedidos e cache curto               │
└───────┬──────────────────────────────┬───────────┘
        │ interface "Agenda"            │
┌───────▼─────────────┐        ┌────────▼──────────┐
│ Adaptador Sessão    │  ou    │ Adaptador API     │
│ (navegador salvo)   │        │ oficial Docplanner│
└───────┬─────────────┘        └────────┬──────────┘
        └──────────► Doctoralia ◄───────┘

Espelho Google Calendar: usa a mesma interface "Agenda"; roda no cron de
15 min e também logo após uma escrita confirmada.
```

### Interface "Agenda"

Um contrato único, com duas implementações. Operações: listar profissionais e
unidades, listar serviços de um profissional, horários livres, consultas num período,
buscar paciente, criar consulta, alterar consulta, cancelar consulta, estado do acesso.
Cada adaptador declara quais operações suporta; o servidor só publica as ferramentas
que o adaptador ativo suporta.

O adaptador de sessão mantém um navegador aberto, reaproveita o token que a página usa
e o renova quando expira, em vez de abrir o Chrome a cada pedido como o robô faz hoje.

### Ferramentas

Leitura:

- `listar_profissionais` — profissionais, especialidade, unidades e se atende
  teleconsulta.
- `listar_servicos` — serviços de um profissional, com duração.
- `buscar_horarios_livres` — por profissional, serviço e período (máximo 14 dias por
  chamada), opcionalmente por unidade. Não devolve nenhum dado de paciente.
- `listar_consultas` — consultas num período. Exige permissão de agenda completa.
- `buscar_paciente` — por nome ou telefone. Exige permissão de agenda completa.
- `estado_do_acesso` — se a sessão está viva e quando a agenda foi lida pela última vez.

Escrita (cada uma em duas etapas):

- `preparar_agendamento` / `preparar_remarcacao` / `preparar_cancelamento` — valida,
  confere que o horário ainda está livre, não altera nada e devolve um resumo legível
  mais um código de confirmação válido por 5 minutos.
- `confirmar_operacao` — recebe o código e executa. Antes de gravar, confere de novo o
  horário. Depois de gravar, lê a consulta de volta no Doctoralia e só então responde
  que deu certo. O mesmo código usado duas vezes devolve o mesmo resultado, sem
  duplicar.

As duas etapas servem para validar, evitar duplicidade e dar ao agente um resumo para
mostrar à pessoa antes de fechar. Elas **não provam** que um humano aprovou: um agente
pode chamar as duas em seguida. Por isso a permissão de escrita só é dada a agentes em
que a clínica confia para marcar sozinhos (decisão do desenho, para conferir).

Paciente no agendamento: `preparar_agendamento` recebe o identificador de um paciente
achado por `buscar_paciente`, ou nome e telefone de um paciente novo, que é cadastrado
na confirmação. Os demais campos obrigatórios (particular ou convênio, primeira vez,
sala) são definidos pelo que a captura da etapa 2 mostrar; o padrão é particular, já
que a clínica só trabalha com convênio por reembolso.

### Permissões

Cada credencial tem um nível:

1. **horários** — só profissionais, serviços, horários livres e estado.
2. **agenda** — nível 1 mais consultas e busca de paciente.
3. **escrita** — nível 2 mais marcar, remarcar e cancelar.

Decisão do desenho: a Tawany começa no nível 1. Ela passa a oferecer horários reais e
continua chamando a recepção para fechar. Subir o nível dela é trocar uma configuração,
não reconstruir.

### Autenticação

- Claude e ChatGPT conectam por OAuth (é o que os conectores remotos deles exigem). O
  login é restrito a uma lista de e-mails da clínica.
- Agentes que só mandam cabeçalho (o CRM, scripts) usam uma chave por agente.
- Toda chamada é registrada com a credencial que a fez.

### Proteções

- Escrita vem **desligada** por configuração. Só é ligada depois que os pedidos de
  criar, alterar e cancelar forem capturados e validados (ver etapa 2).
- Limite de pedidos ao Doctoralia e cache de poucos segundos para leituras repetidas,
  para o uso por agentes não parecer um ataque.
- Sessão caída: as ferramentas respondem com um erro claro ("agenda indisponível, a
  equipe foi avisada"), e o aviso por e-mail que já existe é disparado. Nenhum agente
  recebe dado velho como se fosse atual.
- Registro de auditoria: quem, quando, qual operação, qual consulta. Sem nome,
  telefone ou observação de paciente no registro.
- Segredos (sessão, tokens do Google, chaves) ficam só no servidor, fora do repositório.

### Erros

Toda falha devolve uma mensagem que o agente pode repetir ao paciente e um código
estável (`HORARIO_OCUPADO`, `SESSAO_EXPIRADA`, `SEM_PERMISSAO`, `CODIGO_EXPIRADO`,
`DOCTORALIA_FORA`). Em `HORARIO_OCUPADO`, a resposta já traz os horários livres
mais próximos.

### Testes

- A interface "Agenda" tem um adaptador falso em memória; ferramentas, permissões,
  confirmação em duas etapas e repetição são testadas contra ele.
- O adaptador de sessão é testado contra respostas gravadas, com os dados de paciente
  trocados por fictícios.
- Escrita real é validada numa agenda de teste do Doctoralia com um paciente fictício,
  antes de ligar a configuração.

### Convivência com o robô atual

O servidor novo **substitui** o `doctoralia-sync` na VPS: dois processos não podem usar
o mesmo perfil do Chrome. Na virada, o cron antigo é desligado e o espelho passa a
rodar dentro do servidor. O relogin continua como hoje (uma pessoa roda o
`relogar-daqui.sh` no computador e a sessão nova é copiada para a VPS), com um passo a
mais: o servidor fecha o navegador antes da cópia e reabre depois.

O código do `doctoralia-sync` não está no repositório; as fontes (sem `node_modules`,
`perfil`, `captura`, `agenda.json`, `.env` e arquivos de credenciais) são trazidas para
cá na etapa 1.

## Etapas de entrega

1. **Leitura.** Servidor MCP, autenticação, permissões, adaptador de sessão com as
   ferramentas de leitura, espelho do Google Calendar movido para dentro do projeto.
   Resultado: qualquer agente conectado vê horários livres reais.
2. **Escrita.** Uma pessoa da clínica marca, remarca e cancela uma consulta de teste
   com a captura ligada; a partir disso, implementar as ferramentas de escrita,
   validar na agenda de teste e ligar a configuração.
3. **Ligações.** Conectar Claude, ChatGPT e Muse; ligar a Tawany no nível 1; ajustar o
   prompt dela para oferecer horários reais.
4. **API oficial.** Em paralelo desde o início, a clínica pede o acesso de integração
   à Doctoralia. Quando chegar, implementar o segundo adaptador e trocar.

## Decisões do desenho (minhas, para conferir)

- Linguagem e base: TypeScript em Node, com o SDK oficial de MCP, porque o robô atual
  já é Node com Playwright e será reaproveitado.
- Hospedagem: a mesma máquina (VPS) onde o robô roda hoje, porque o adaptador de sessão
  precisa do Chrome e do perfil salvo ao lado dele.
- Nomes das ferramentas e mensagens em português.
- Código de confirmação válido por 5 minutos; busca de horários limitada a 14 dias.
- A Tawany começa só com horários livres.
- As duas etapas da escrita não exigem aprovação humana; quem tem permissão de escrita
  marca sozinho.
- Paciente novo pode ser cadastrado pelo agente com nome e telefone.
- O servidor novo substitui o robô antigo na VPS.
- O Muse conecta por um dos dois métodos já previstos (OAuth ou chave no cabeçalho).

## Deixado para quem constrói

- Estrutura de pastas, bibliotecas auxiliares, formato exato das respostas.
- Onde guardar o registro de auditoria e os códigos de confirmação (arquivo ou banco
  leve).
- Como o navegador é mantido aberto e reiniciado.
- Valores exatos de limite de pedidos e de cache.
- Qual provedor faz o login OAuth, desde que respeite a lista de e-mails.

## Respostas do dono (2026-12-18)

- **Duas portas de entrada.** O servidor expõe as mesmas operações por MCP e por HTTP
  simples (JSON), com as mesmas credenciais e permissões. O CRM (Tawany) pode usar
  qualquer uma das duas.
- **Publicação.** O dono publica na VPS da clínica (SEU_SERVIDOR), sob o domínio
  dermatocopacabana.com.br. O dono escreveu "dermatocopacana.com.br"; assumido como
  erro de digitação, já que o CRM está em crm.dermatocopacabana.com.br. Subdomínio
  proposto: `agenda.dermatocopacabana.com.br` (decisão do desenho, para conferir). O
  plano termina com um roteiro de publicação para o dono executar.

## Perguntas ainda em aberto

- O acesso de integração da Doctoralia já foi pedido? (não bloqueia as etapas 1 a 3)
- Existe, ou pode ser criada, uma agenda de teste no Doctoralia para validar a escrita?
  (bloqueia só a etapa 2)
