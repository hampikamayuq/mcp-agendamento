# Publicar o servidor da agenda na VPS

Este roteiro coloca o servidor no ar em **https://agenda.dermatocopacabana.com.br**.
Siga os passos na ordem. Cada passo diz o que digitar e o que você deve ver.

> **Confirme antes de começar:** o endereço `agenda.dermatocopacabana.com.br` é uma
> suposição. Se você quiser outro endereço, troque-o em todo este roteiro, no arquivo
> `deploy/Caddyfile` e na linha `URL_PUBLICA` do `.env` (passo 3). O endereço precisa
> apontar para o IP da VPS (um registro "A" no painel onde o domínio está registrado).

Convenções: comandos em caixa cinza são para copiar e colar no terminal da VPS, a
não ser que o passo diga "no seu computador". `usuario@SEU_SERVIDOR` é o seu acesso à
VPS (o usuário e o endereço que você já usa para entrar nela).

---

## 1. Instalar o Node 22 e o Google Chrome

Entre na VPS (`ssh usuario@SEU_SERVIDOR`) e rode:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
wget -q -O /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt-get install -y /tmp/chrome.deb
```

Conferir: `node --version` mostra algo que começa com `v22` e
`google-chrome --version` mostra o número da versão.

Se o usuário `robo` ainda não existir na VPS (ele já existe se o robô antigo roda aí),
crie-o: `sudo adduser --disabled-password --gecos "" robo`.

## 2. Baixar o projeto e montar

```bash
sudo -iu robo
git clone URL_DO_REPOSITORIO /home/robo/mcp-agendamento
cd /home/robo/mcp-agendamento
npm ci && npm run build
```

(Troque `URL_DO_REPOSITORIO` pelo endereço do repositório no GitHub.)

Conferir: ao final aparece a pasta `dist` (`ls dist` lista `servidor.js`) e nenhuma
mensagem de erro em vermelho.

## 3. Criar o `.env` e as chaves de acesso

Ainda como `robo`, na pasta `/home/robo/mcp-agendamento`:

```bash
cp .env.exemplo .env
nano .env
```

Preencha no mínimo estas linhas (as demais podem ficar vazias):

| Linha | O que colocar |
|---|---|
| `URL_PUBLICA` | `https://agenda.dermatocopacabana.com.br` |
| `ADAPTADOR` | `sessao` (Doctoralia de verdade) |
| `GOOGLE_CALENDAR_ID` | o id do Google Calendar do espelho (o mesmo que o robô antigo usa) |
| `GMAIL_USUARIO`, `GMAIL_SENHA_APP`, `AVISO_PARA` | os três, para receber o e-mail de "sessão caiu" (ou nenhum) |

Para salvar no `nano`: `Ctrl+O`, `Enter`, `Ctrl+X`.

A VPS é compartilhada com outro sistema: deixe o `.env` legível só pelo `robo`.

```bash
chmod 600 .env
```

Agora crie as chaves de acesso. Cada agente (Claude, ChatGPT, Muse, o CRM) ganha a sua.
Nível `1` só vê horários livres; nível `2` vê também consultas e pacientes.

```bash
cp credenciais.exemplo.json credenciais.json
npm run gerar-chave -- agente-claude 1
```

O comando mostra duas coisas:

1. `Chave (mostrada só desta vez, guarde-a): ...` — copie essa chave para um lugar
   seguro (gerenciador de senhas). **Ela não aparece de novo.**
2. Uma linha `{"id":"agente-claude","sha256":"...","nivel":1}` — cole essa linha dentro da
   lista `"chaves"` do `credenciais.json` (`nano credenciais.json`), apagando a linha de
   exemplo e separando as linhas com vírgula. Em `"emails"`, deixe o seu e-mail com nível `3`
   (ou o que você usa para entrar pelo Claude/ChatGPT).

Repita o `npm run gerar-chave` para cada agente. Depois, restrinja o arquivo:

```bash
chmod 600 credenciais.json
```

## 4. Desligar o robô antigo (não pule!)

O robô antigo e o servidor novo usam o mesmo perfil do Chrome e escrevem no mesmo
Google Calendar. Se os dois ficarem ligados, um atrapalha o outro e o calendário pode
ficar bagunçado. Como `robo`:

```bash
crontab -e
```

Apague a linha que chama `rodar.sh` (algo como `*/15 * * * * /home/robo/doctoralia-sync/rodar.sh`),
salve e saia. Conferir: `crontab -l` não mostra mais nenhuma linha com `rodar.sh`.

## 5. Copiar a sessão do Doctoralia e as chaves do Google

Ainda como `robo`, copie da pasta do robô antigo (`/home/robo/doctoralia-sync`). **Não
apague a pasta antiga**: o script de relogin ainda usa o buscador de código do Gmail
que está nela.

```bash
cp -r /home/robo/doctoralia-sync/perfil /home/robo/mcp-agendamento/perfil
cp /home/robo/doctoralia-sync/google-*.json /home/robo/mcp-agendamento/
ls /home/robo/mcp-agendamento/google-*.json
```

Conferir: o `ls` lista os dois arquivos `google-*.json` (por exemplo
`google-oauth-client.json` e `google-token.json`).

A VPS é compartilhada com outro sistema: deixe esses arquivos legíveis só pelo `robo`.

```bash
chmod 600 /home/robo/mcp-agendamento/google-*.json
```

## 6. Conferir a leitura da agenda (antes de abrir para os agentes)

Como `robo`, ainda com o serviço desligado (o Chrome só abre o perfil uma vez por vez):

```bash
cd /home/robo/mcp-agendamento
PASTA_PERFIL=./perfil npx tsx scripts/ler-uma-vez.ts
```

Conferir: aparece uma linha com contagens (`profissionais`, `servicos`, `horariosLivres7d`,
`consultas7d`). Se ela falhar, ou se `horariosLivres7d` for `0` quando você sabe que há
horários livres, não libere o serviço para nenhum agente.

Os nomes dos parâmetros que o Doctoralia espera ficam em um arquivo só,
`src/agenda/sessao/parametros.ts`, e foram conferidos em 19/12/2026 contra o código da
própria tela do Doctoralia e contra as respostas dele:

- **Horários livres:** `startDate` e `endDate`, com `endDate` exclusivo (o servidor manda o
  dia seguinte ao último dia pedido). O Doctoralia não filtra por serviço: devolve a grade
  crua da agenda. É o servidor que lê a duração do serviço e devolve só os inícios em que
  ele cabe inteiro em horários livres seguidos.
- **Busca de pacientes:** `filter`.

Se um dia o Doctoralia mudar esses nomes, a leitura acima passa a falhar. Para descobrir
os nomes novos, rode `node scripts/sondar-consultas.mjs` em um computador onde você
consiga ver a janela do Chrome, com a sessão do Doctoralia aberta: abra o formulário de
nova consulta, escolha um profissional e um serviço e digite um **nome fictício** no campo
de paciente (nunca o de um paciente real: a saída do script é enviada a quem for conferir).
O script lista os pedidos que a tela faz, com os nomes dos parâmetros.

## 7. Instalar e iniciar o serviço

Saia do usuário `robo` (`exit`) e, como seu usuário normal:

```bash
sudo cp /home/robo/mcp-agendamento/deploy/agenda.service /etc/systemd/system/agenda.service
sudo systemctl daemon-reload
sudo systemctl enable --now agenda
sleep 5
curl http://127.0.0.1:8787/saude
```

Conferir: o `curl` responde `{"ok":true}`. Se não responder, veja o que houve com
`journalctl -u agenda -n 50`.

## 8. Configurar o endereço público (HTTPS)

**Se a VPS ainda não tem proxy** (nem Caddy, nem nginx, nem Traefik), use o Caddy:

```bash
sudo apt-get install -y caddy
sudo cp /home/robo/mcp-agendamento/deploy/Caddyfile /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

O Caddy busca o certificado HTTPS sozinho; as portas 80 e 443 precisam estar abertas.

**Se a VPS já usa nginx** (o CRM está nela), não instale o Caddy: acrescente este bloco
a um arquivo novo em `/etc/nginx/sites-available/agenda`:

```nginx
server {
    server_name agenda.dermatocopacabana.com.br;
    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 300s;
    }
}
```

Depois:

```bash
sudo ln -s /etc/nginx/sites-available/agenda /etc/nginx/sites-enabled/agenda
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d agenda.dermatocopacabana.com.br
```

(O `certbot` coloca o HTTPS. Se ele não estiver instalado: `sudo apt-get install -y certbot python3-certbot-nginx`.)

**Se a VPS já usa Traefik em um contêiner Docker**, não instale Caddy nem nginx. O
Traefik está dentro de um contêiner e não alcança `127.0.0.1` da VPS, então o servidor
precisa escutar também no gateway da rede do Traefik.

1. Descubra a rede, o gateway e o nome do `certresolver` (troque `traefik` pelo nome do
   contêiner, se for outro):

   ```bash
   docker inspect traefik --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} gateway={{$v.Gateway}} {{end}}'
   docker inspect traefik --format '{{json .Args}}' | tr ',' '\n' | grep -E "certificatesresolvers|providers|entrypoints"
   ```

   Nos exemplos abaixo: rede `n8n-proxy`, gateway `172.19.0.1`, certresolver `le`,
   entrada `websecure`. Troque pelos seus.
2. No `.env` do servidor, preencha `ESCUTA_EXTRA=172.19.0.1` e reinicie:
   `sudo systemctl restart agenda`.
3. Se o firewall da VPS (UFW) estiver ativo, libere só essa porta, só para a rede do Traefik:

   ```bash
   sudo ufw allow from 172.19.0.0/16 to 172.19.0.1 port 8787 proto tcp
   ```
4. Crie a rota em um projeto separado, sem mexer no arquivo do Traefik nem nas outras
   rotas. O contêiner abaixo só carrega os rótulos; o tráfego vai direto para o servidor.
   Salve como `/root/agenda-traefik/docker-compose.yml`:

   ```yaml
   services:
     agenda-rota:
       image: traefik/whoami:latest
       container_name: agenda-rota
       restart: unless-stopped
       networks:
         - proxy
       labels:
         - "traefik.enable=true"
         - "traefik.docker.network=n8n-proxy"
         - "traefik.http.routers.agenda-mcp.rule=Host(`agenda.dermatocopacabana.com.br`)"
         - "traefik.http.routers.agenda-mcp.entrypoints=websecure"
         - "traefik.http.routers.agenda-mcp.tls.certresolver=le"
         - "traefik.http.routers.agenda-mcp.service=agenda-mcp"
         - "traefik.http.services.agenda-mcp.loadbalancer.server.url=http://172.19.0.1:8787"
   networks:
     proxy:
       external: true
       name: n8n-proxy
   ```

   Depois: `sudo docker compose -f /root/agenda-traefik/docker-compose.yml up -d`. O
   Traefik busca o certificado HTTPS sozinho em alguns segundos.

Use o que já existe na VPS; não rode dois proxies ao mesmo tempo.

Conferir, **no seu computador**: abra no navegador
`https://agenda.dermatocopacabana.com.br/saude`. Deve aparecer `{"ok":true}` e o cadeado
de HTTPS.

## 9. Testar com uma chave

No seu computador (troque `SUA_CHAVE` pela chave do passo 3):

```bash
curl -s -X POST -H "Authorization: Bearer SUA_CHAVE" -H "Content-Type: application/json" -d '{}' \
  https://agenda.dermatocopacabana.com.br/api/v1/estado_do_acesso
curl -s -X POST -H "Authorization: Bearer SUA_CHAVE" -H "Content-Type: application/json" -d '{}' \
  https://agenda.dermatocopacabana.com.br/api/v1/listar_profissionais
```

Conferir:

- O primeiro responde algo com `"ok":true` dentro de `"dados"`.
  **Logo depois de ligar o serviço, o servidor faz a primeira leitura da agenda e pode
  responder `"ok":false` por alguns segundos.** Isso é normal: espere uns 30 segundos e
  repita. Só se continuar `false` depois de 2 minutos é que há problema (provavelmente a
  sessão do Doctoralia caiu: veja "Quando a sessão cair" no fim).
- O segundo lista os profissionais da clínica.

## 10. Conferir o espelho no Google Calendar

O espelho copia a agenda para o Google Calendar a cada 15 minutos, **somente** com
`ADAPTADOR=sessao` e `GOOGLE_CALENDAR_ID` preenchido. Na VPS:

```bash
journalctl -u agenda --since "20 minutes ago" | grep espelho
```

Conferir: aparece uma linha do tipo `espelho: criar 0, atualizar 0, apagar 0`
(os números podem ser outros; na primeira vez em que o espelho novo roda costuma ser
tudo 0 porque o robô antigo já copiou). Outras linhas possíveis:

- `espelho: desligado (ADAPTADOR=falso)` — o `.env` está com `ADAPTADOR=falso`. Troque
  para `sessao` e reinicie: `sudo systemctl restart agenda`.
- `espelho: falhou ...` — o espelho tentou e deu erro; mande a linha para quem cuida do sistema.
- `espelho: desligado (credenciais do Google não encontradas)` — faltam os arquivos do
  Google na pasta do servidor (`google-oauth-client.json` e `google-token.json`, ou
  `google-sa.json`). Refaça o passo 5 e reinicie.
- `espelho: desligado (credenciais do Google ilegíveis)` — os arquivos existem, mas não
  puderam ser lidos (cópia cortada ou com defeito). Copie-os de novo e reinicie. O
  servidor continua atendendo os agentes sem o espelho, e o texto do erro não é gravado
  de propósito, para não vazar a credencial.
- nenhuma linha `espelho:` — o `GOOGLE_CALENDAR_ID` está vazio no `.env`.

Se a primeira linha ainda não apareceu, espere até 15 minutos e repita o comando.
Depois abra o Google Calendar e confira que as consultas de hoje estão lá.

## Marcar, remarcar e cancelar (escrita)

O servidor sobe só com leitura. Para os agentes também marcarem, remarcarem e cancelarem:

1. No `.env`, coloque `ESCRITA=true`.
2. No `credenciais.json`, dê nível `3` às credenciais que podem gravar na agenda.
3. Reinicie: `sudo systemctl restart agenda`. No registro (`journalctl -u agenda -n 20`) deve
   aparecer `[servidor] escrita: LIGADA`.

Toda gravação é feita em duas etapas: o agente prepara (recebe um resumo e um código que vale
5 minutos) e depois confirma com o código. Isso evita erro e duplicidade, mas **não prova que
uma pessoa aprovou**: quem tem nível 3 grava sozinho na agenda de verdade. O paciente recebe
os avisos do Doctoralia conforme a configuração de cada agenda.

Só é possível marcar em horário que aparece como livre, então um profissional sem períodos de
atendimento cadastrados no Doctoralia não recebe marcações por aqui. O agendamento usa o
cadastro de um paciente que já existe ou cadastra um paciente novo com nome completo e telefone;
o cadastro só é criado na confirmação. Mesmo nome e telefone de um cadastro existente é recusado.

Telefone brasileiro vai com DDD. Estrangeiro vai com `+` e o código do país (por exemplo
`+1 202 555 0123`) e é guardado assim. Sem número, o cadastro só segue se houver e-mail; se o
Doctoralia não aceitar, o agente recebe o erro e prepara de novo com um telefone. Para corrigir o
número de um cadastro que já existe há `preparar_troca_de_telefone`, também em duas etapas.

O paciente novo também pode levar, quando a pessoa informar: CPF **ou** passaporte, data de
nascimento, sexo, e-mail e endereço (CEP, rua, número, bairro, cidade e estado). Tudo é opcional
e conferido antes de gravar (dígitos do CPF, data real, CEP com 8 dígitos, sigla do estado); os
dados aparecem no resumo para a pessoa confirmar. CPF que já tem cadastro é recusado, com o
número do cadastro existente. O CEP não preenche o endereço sozinho. Se só o endereço falhar ao
gravar, a consulta é marcada mesmo assim e o resumo final avisa para completar a ficha.

Para desligar: `ESCRITA=false` (ou apague a linha) e reinicie.

## 11. Como voltar atrás

Se algo der errado e você quiser voltar ao robô antigo:

```bash
sudo systemctl disable --now agenda
sudo -iu robo crontab -e
```

No `crontab`, devolva a linha que você apagou no passo 4 (`*/15 * * * * /home/robo/doctoralia-sync/rodar.sh`).
**Nunca deixe o serviço novo e a linha do cron ligados juntos.**

---

## Quando a sessão do Doctoralia cair

O Doctoralia derruba a sessão do robô de vez em quando. Você recebe um e-mail
"sessão caiu", ou o `estado_do_acesso` fica `"ok":false` por mais de 2 minutos. Reiniciar o
serviço não resolve: é preciso refazer o login, com uma pessoa na frente de uma tela. Há dois
caminhos.

### Na própria VPS, pela área de trabalho remota

Serve quando a VPS tem área de trabalho remota (XRDP). Dá para fazer do celular, com um
aplicativo de área de trabalho remota. Num terminal **dentro** da área de trabalho remota:

```bash
sudo /home/robo/mcp-agendamento/scripts/relogar-na-vps.sh
```

O script para o serviço e abre o Google Chrome comum no perfil do robô. Faça o login e,
**quando a agenda aparecer, feche a janela**: o serviço volta e a primeira leitura é
conferida. No final deve aparecer `Pronto: sessão renovada e a agenda voltou a ler o Doctoralia.`

O Chrome tem de ser o comum: o Doctoralia recusa o login numa janela aberta por automação
(conferido em 2026-12-23). Outro navegador não serve, porque o robô só lê a sessão guardada
no perfil do Chrome dele.

### No seu computador

Para refazer o login **no seu computador**, dentro da pasta do projeto (precisa de
`npm ci` feito uma vez e de um arquivo `.env` local com `DOCTORALIA_EMAIL=` o e-mail do
robô no Doctoralia):

```bash
VPS=usuario@SEU_SERVIDOR CHAVE_TESTE=SUA_CHAVE ./scripts/relogar-daqui.sh
```

O script pede a senha do Doctoralia (não aparece ao digitar), abre uma janela do
Chrome, entra sozinho, busca o código no Gmail do robô se pedirem, e você só resolve a
verificação anti-robô se ela aparecer. Depois ele **para o serviço na VPS**, copia a
sessão nova, **liga o serviço de novo** e testa por até 2 minutos. No final deve
aparecer `Pronto: sessão renovada e o endereço público responde ok.`

Se `VPS` não for informada, o script para com uma mensagem pedindo o endereço.
