# Conectar os agentes ao servidor da agenda

Este guia mostra como ligar o Claude, o ChatGPT, o Muse, o CRM (Tawany) e outros
agentes ao servidor da agenda. Antes dele, o servidor precisa estar no ar: veja
`docs/publicacao.md`.

> **Confirme o endereço.** Em todo o guia usamos `https://agenda.dermatocopacabana.com.br`.
> Esse endereço é uma suposição que ainda precisa da sua confirmação. Se for outro,
> troque-o em todos os exemplos.

## O que o servidor faz (e não faz)

- **Só leitura.** Nesta etapa os agentes podem ver profissionais, serviços, horários
  livres, consultas e pacientes. **Nenhum agente consegue marcar, remarcar ou cancelar
  nada.** Não existe operação de escrita ainda.
- Tem **duas portas**, com as mesmas operações:
  - **MCP**, em `https://agenda.dermatocopacabana.com.br/mcp`: para Claude, ChatGPT, Muse e
    outros programas que "falam MCP".
  - **HTTP simples**, em `https://agenda.dermatocopacabana.com.br/api/v1/...`: para o CRM e
    qualquer sistema que só sabe fazer chamadas HTTP.

## Como o agente se identifica

Há duas formas. Cada agente usa **uma** delas.

| Forma | Como é | Para quem |
|---|---|---|
| **Chave de acesso** | Um texto que começa com `agd_`, enviado no cabeçalho `Authorization: Bearer agd_...` | Agentes que deixam você digitar um cabeçalho ou um token: CRM, Claude Code, Muse e outros |
| **Login (OAuth)** | O agente abre uma tela de login e a pessoa entra com o e-mail dela | Produtos que só aceitam conector com login, como o Claude (claude.ai) e o ChatGPT |

### Chaves de acesso

A chave é criada na VPS, na pasta do projeto, com o nível de permissão do agente
(veja a tabela de níveis adiante):

```bash
npm run gerar-chave -- nome-do-agente 1
```

O comando mostra a chave **uma única vez**. Copie-a para um gerenciador de senhas.
O servidor guarda só uma "impressão digital" (`sha256`) da chave, na linha que o comando
também mostra e que você cola em `"chaves"` no arquivo `credenciais.json`
(passo 3 de `docs/publicacao.md`). Se perder a chave, gere outra; não há como recuperá-la.
Para cancelar o acesso de um agente, apague a linha dele em `credenciais.json` e
reinicie o serviço (`sudo systemctl restart agenda`).

### Login (OAuth): o que você precisa providenciar

O servidor **só confere** o login (valida o "crachá" digital, que se chama token). Ele
**não emite** tokens. Quem emite é um **provedor de login externo**, que você ainda
precisa escolher. Sem ele, só as chaves de acesso funcionam.

O provedor precisa:

1. **Emitir tokens JWT assinados com algoritmo assimétrico** (`RS256`, `ES256`, `PS256` ou
   `EdDSA`) **e publicar as chaves públicas** para o servidor conferir a assinatura.
   O servidor procura o endereço dessas chaves nos metadados do provedor
   (`/.well-known/oauth-authorization-server` ou `/.well-known/openid-configuration`).
2. Colocar no token o **e-mail** da pessoa (campo `email`). O servidor só aceita quem
   tem o e-mail listado em `credenciais.json`.
3. Colocar no token o **emissor** (campo `iss`) e a **audiência** (campo `aud`)
   iguais ao que você configurou no servidor (abaixo).
4. Aceitar o **registro automático de clientes** que Claude e ChatGPT fazem
   (isto não é conferido pelo servidor).

> **Antes de contratar um provedor**, confira na documentação atual dele os itens 1, 2 e
> 4: se emite JWT com o campo `email`, se publica as chaves públicas e se aceita o
> registro de clientes. O guia não indica um provedor porque o dono ainda não escolheu.

Depois de escolher o provedor, no arquivo `.env` da VPS preencha **as duas** linhas
(ou nenhuma):

| Linha | O que colocar |
|---|---|
| `OAUTH_EMISSOR` | O endereço do emissor **exatamente como aparece no token** (campo `iss`). O servidor aceita com ou sem a barra `/` no final. |
| `OAUTH_AUDIENCIA` | O valor que o provedor coloca no campo `aud` do token para este servidor. |

Em `credenciais.json`, na parte `"emails"`, liste cada pessoa e o nível dela:

```json
"emails": {
  "pessoa@exemplo.com": 2
}
```

Reinicie: `sudo systemctl restart agenda`.

**Verificação do e-mail (`email_verified`).** Por padrão, o token precisa trazer
`email_verified: true`, ou seja, o provedor confirma que a pessoa é dona daquele e-mail.
Isso evita que alguém crie uma conta com o e-mail de outra pessoa e entre no lugar dela.
Se o seu provedor **não** manda esse campo e por isso ninguém consegue entrar, você pode
desligar a exigência com `OAUTH_EXIGIR_EMAIL_VERIFICADO=false` no `.env`. Com `false`, o
servidor ainda recusa o token que diga `email_verified: false`, mas **aceita token sem o
campo**. Só faça isso se o provedor **não deixa ninguém criar conta sem confirmar o
e-mail** (por exemplo, se só você cadastra os usuários). Risco: se o provedor aceitar
cadastros abertos sem confirmação, uma pessoa de fora pode se cadastrar com o e-mail
de um usuário autorizado e ver os dados da agenda.

## Níveis de permissão

| Nível | Nome | Operações liberadas |
|---|---|---|
| **1** | horários | `listar_profissionais`, `listar_servicos`, `buscar_horarios_livres`, `estado_do_acesso` |
| **2** | agenda | as do nível 1 e também `listar_consultas`, `buscar_paciente` |
| **3** | escrita | as do nível 2. **Não é usado nesta etapa**: não há operação de escrita |

- O nível 1 **não mostra nomes de pacientes**. As ferramentas do nível 2 nem aparecem
  na lista do agente de nível 1: pela porta MCP ele simplesmente não as vê. Quem responde
  `SEM_PERMISSAO` nesse caso é a porta HTTP (`/api/v1/...`), com o código 403.
- **Recomendação: o agente da secretária (Tawany) usa uma chave de nível 1.** Ela
  consulta horários livres sem acesso aos dados dos pacientes.
- Dê nível 2 só a quem precisa ver consultas e pacientes (por exemplo, você).

Limites: `buscar_horarios_livres` aceita no máximo **14 dias** por chamada e não aceita
datas passadas; `listar_consultas` aceita no máximo **31 dias**. As datas são sempre no
formato `AAAA-MM-DD`, no horário de São Paulo. Se a lista vier vazia por falta de
horário livre, isso é uma resposta normal, diferente de um erro.

**Aviso:** a busca de horários livres e a busca de pacientes só estão confirmadas depois que o
dono conferir a saída da sondagem contra `src/agenda/sessao/parametros.ts` (passo 6 de
`docs/publicacao.md`); até lá, trate esses resultados com cautela.

---

## Claude (claude.ai e aplicativos) e ChatGPT

Estes produtos usam um **conector remoto** com login (OAuth). Você vai informar:

- **Endereço do servidor (URL):** `https://agenda.dermatocopacabana.com.br/mcp`
- **Autenticação:** login/OAuth (a pessoa entra com o e-mail dela)

Passos:

1. Providencie o provedor de login e preencha `OAUTH_EMISSOR`, `OAUTH_AUDIENCIA` e os
   e-mails em `credenciais.json` (seção "Login (OAuth)" acima).
2. No produto, procure a opção de adicionar um conector ou servidor MCP personalizado
   e informe a URL acima. **O nome exato do menu muda de produto para produto e de
   versão para versão**: confira na ajuda atual do Claude e do ChatGPT. Contas de
   equipe ou empresa às vezes exigem que o administrador libere conectores.
3. Faça o login quando o produto pedir, com um e-mail que está em `credenciais.json`.

**A chave `agd_...` não é o caminho para estes dois produtos**: eles pedem login para conectores remotos. Se a tela de algum deles também aceitar um token ou cabeçalho fixo, confira na documentação atual dele; nesse caso vale o bloco seguinte.

---

## Claude Code, Muse e outros clientes MCP que aceitam cabeçalho

Para programas que deixam informar um cabeçalho, use:

- **URL:** `https://agenda.dermatocopacabana.com.br/mcp`
- **Cabeçalho:** `Authorization: Bearer agd_SUA_CHAVE`

Troque `agd_SUA_CHAVE` pela chave gerada para aquele agente. Cada agente deve ter a
sua chave (assim você cancela um sem afetar os outros).

Cada programa tem o seu jeito de cadastrar um servidor MCP remoto com cabeçalho
(arquivo de configuração, comando ou tela). **Confira na documentação atual do Claude
Code, do Muse e de cada outro cliente** como se faz; o que eles pedem é a URL, o tipo
de conexão "HTTP" (ou "Streamable HTTP") e o cabeçalho acima. A tela exata pode ser
diferente de uma versão para outra.

Para conferir se a chave funciona antes de configurar o cliente, use o teste da
próxima seção (`GET /saude` e uma chamada de `estado_do_acesso`).

---

## CRM (Tawany) e sistemas que só fazem HTTP

Não precisa de MCP: o CRM chama endereços simples e recebe JSON. Em todos os exemplos
abaixo, troque `agd_SUA_CHAVE` pela chave do agente (nunca coloque uma chave real em
documento ou mensagem).

**1. Conferir se o servidor está no ar** (não precisa de chave):

```bash
curl -s https://agenda.dermatocopacabana.com.br/saude
```

Resposta: `{"ok":true}`

**2. Descobrir as operações liberadas para a chave:**

```bash
curl -s -H "Authorization: Bearer agd_SUA_CHAVE" \
  https://agenda.dermatocopacabana.com.br/api/v1/operacoes
```

A resposta lista, em `dados.operacoes`, o `nome`, a `descricao` e os campos de `entrada`
de cada operação. Uma chave de nível 1 vê 4 operações; uma de nível 2 vê 6.

**3. Chamar uma operação de nível 1** (`POST /api/v1/<operacao>`, corpo em JSON):

```bash
curl -s -X POST \
  -H "Authorization: Bearer agd_SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{}' \
  https://agenda.dermatocopacabana.com.br/api/v1/listar_profissionais
```

Resposta (exemplo fictício, a agenda real mostra os profissionais da clínica):

```json
{"ok":true,"dados":{"profissionais":[{"agendaId":101,"nome":"Dra. Exemplo","especialidade":"Dermatologia","unidade":"Unidade Exemplo","unidadeId":1,"teleconsulta":false}]}}
```

Use o `agendaId` para pedir os serviços (`listar_servicos`, com `{"agenda_id": 101}`)
e depois os horários livres:

```bash
curl -s -X POST \
  -H "Authorization: Bearer agd_SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{"agenda_id": 101, "servico_id": 5, "de": "2026-12-21", "ate": "2026-12-27"}' \
  https://agenda.dermatocopacabana.com.br/api/v1/buscar_horarios_livres
```

Resposta (exemplo fictício): `{"ok":true,"dados":{"horarios":[{"agendaId":101,"inicio":"2026-12-21T09:00:00","fim":"2026-12-21T09:30:00"}]}}`

**4. Chamar uma operação de nível 2** (só com chave de nível 2 ou mais):

```bash
curl -s -X POST \
  -H "Authorization: Bearer agd_SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{"de": "2026-12-21", "ate": "2026-12-27"}' \
  https://agenda.dermatocopacabana.com.br/api/v1/listar_consultas
```

Com a chave de nível 1 (a da Tawany), esta mesma chamada é recusada, como esperado:

```json
{"ok":false,"erro":{"codigo":"SEM_PERMISSAO","mensagem":"A operação 'listar_consultas' exige permissão de nível 2."}}
```

**Formato de toda resposta.** Sucesso: `{"ok":true,"dados":{...}}`. Erro:
`{"ok":false,"erro":{"codigo":"...","mensagem":"..."}}`. O que o CRM deve olhar é o
`codigo` (veja a próxima seção). Os horários vêm em hora local de São Paulo
(`AAAA-MM-DDTHH:MM:SS`, sem fuso).

---

## O que fazer quando der erro

O servidor devolve um **código** fixo. Na porta MCP o texto do erro começa com o mesmo
código (por exemplo `SEM_PERMISSAO: ...`).

| Código | O que significa | O que fazer |
|---|---|---|
| `ENTRADA_INVALIDA` | O pedido está errado: data fora do formato `AAAA-MM-DD`, período maior que o limite (14 dias para horários, 31 para consultas), fim antes do início, início no passado em `buscar_horarios_livres`, campo faltando, ou `termo` com menos de 3 letras. | Leia a `mensagem`: ela diz o que corrigir. Corrija o pedido e envie de novo. |
| `SEM_PERMISSAO` | Chave ausente, errada ou cancelada (HTTP 401), ou a chave não tem o nível da operação (HTTP 403). Na porta MCP, uma credencial inválida recebe um erro `401` antes de qualquer ferramenta. | Confira se copiou a chave inteira e se o cabeçalho é `Authorization: Bearer agd_...`. Se a operação exige nível 2, use uma chave de nível 2 ou peça a alteração do nível em `credenciais.json`. |
| `NAO_ENCONTRADO` | Só na porta HTTP: o nome da operação na URL não existe (HTTP 404, por exemplo erro de digitação em `/api/v1/listar_profisionais`). Na porta MCP não aparece, porque o agente só chama as ferramentas que a lista mostra. Um `agenda_id` que não existe **não** tem código garantido: pode vir lista vazia ou `DOCTORALIA_FORA`. | Confira o nome da operação em `GET /api/v1/operacoes`. Confira o `agenda_id` em `listar_profissionais` antes de usá-lo. |
| `SESSAO_EXPIRADA` | O servidor perdeu o login dele no Doctoralia. Você também recebe um e-mail de aviso, se o aviso estiver configurado. | Não adianta tentar de novo. Siga "Quando a sessão do Doctoralia cair" no fim de `docs/publicacao.md` para refazer o login. |
| `DOCTORALIA_FORA` | O Doctoralia não respondeu, respondeu algo inesperado ou houve um erro interno. | Espere alguns minutos e tente de novo. Se continuar, chame `estado_do_acesso` e veja o `docs/publicacao.md`. |
| `HORARIO_OCUPADO` | Reservado para escrita: **não ocorre nesta etapa**. | Nada a fazer. |
| `CODIGO_EXPIRADO` | Existe no catálogo de códigos, mas **nenhuma operação desta etapa o devolve**. | Nada a fazer. |

Para saber se o acesso à agenda está funcionando, qualquer agente pode chamar
`estado_do_acesso` (nível 1).

## Boas práticas

- Uma chave por agente; nunca compartilhe a mesma chave entre dois agentes.
- Não cole chaves em e-mails, grupos ou documentos. Se uma chave vazar, apague a linha
  dela em `credenciais.json` e reinicie o serviço.
- Chaves e e-mails ficam só em `credenciais.json` na VPS, que não vai para o repositório.
- O servidor registra quem chamou qual operação (arquivo de auditoria), mas **não**
  registra nomes, telefones ou outros dados de pacientes.
