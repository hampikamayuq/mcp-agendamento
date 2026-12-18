#!/bin/bash
# Refaz o login do robô no Doctoralia A PARTIR DO SEU COMPUTADOR e manda a sessão nova para a VPS.
#
# Por que não é automático: depois de "Entrar", o Doctoralia faz uma verificação anti-robô
# que não passa num navegador sem tela de servidor. Com uma pessoa na frente, passa.
#
# Uso (no computador, dentro da pasta do projeto):
#   VPS=usuario@SEU_SERVIDOR ./scripts/relogar-daqui.sh
#   1. Pergunta a senha do Doctoralia (não aparece ao digitar; não fica gravada).
#   2. Abre a janela, preenche e clica em Entrar. Se pedirem código, ele é buscado no
#      Gmail do robô pela VPS e digitado. Se aparecer uma verificação, resolva na janela.
#   3. Quando a agenda carrega, a janela fecha, o serviço na VPS é parado, a sessão é
#      copiada, o serviço volta e é testado (a primeira leitura leva até 2 minutos).
#
# Variáveis:
#   VPS            (obrigatória) usuário@endereço da VPS, ex.: usuario@SEU_SERVIDOR
#   CHAVE_TESTE    chave de API (qualquer nível) para o teste final; se faltar, é perguntada
#   DOMINIO        domínio público (padrão agenda.dermatocopacabana.com.br)
set -eo pipefail
cd "$(dirname "$0")/.."

if [ -z "$VPS" ]; then
  echo "Erro: informe o endereço da VPS na variável VPS." >&2
  echo "Exemplo: VPS=usuario@SEU_SERVIDOR ./scripts/relogar-daqui.sh" >&2
  exit 1
fi
export VPS
DESTINO="/home/robo/mcp-agendamento"
DOMINIO="${DOMINIO:-agenda.dermatocopacabana.com.br}"

if [ -z "$DOCTORALIA_SENHA" ] && ! grep -q "^DOCTORALIA_SENHA=." .env 2>/dev/null; then
  read -rs -p "Senha do Doctoralia da conta do robô (não aparece ao digitar): " DOCTORALIA_SENHA; echo
  export DOCTORALIA_SENHA
fi
if [ -z "$CHAVE_TESTE" ]; then
  read -rs -p "Chave de API para o teste final (não aparece ao digitar): " CHAVE_TESTE; echo
fi
if [ -z "$CHAVE_TESTE" ]; then
  echo "Erro: sem chave de API não dá para testar no final." >&2
  exit 1
fi

echo "1/4 Abrindo o Doctoralia…"
node scripts/relogar-assistido.mjs

# O perfil do Chrome nunca pode ser copiado com o serviço rodando.
PARADO=0
religar() {
  if [ "$PARADO" = 1 ]; then
    echo "Religando o serviço na VPS…" >&2
    ssh "$VPS" sudo systemctl start agenda || echo "ATENÇÃO: não consegui religar. Rode na VPS: sudo systemctl start agenda" >&2
    PARADO=0
  fi
}
trap religar EXIT

echo "2/4 Parando o serviço na VPS (pode levar até 90 segundos)…"
# Marcado ANTES do stop: se o ssh for interrompido com o systemd ainda parando, o trap religa.
PARADO=1
ssh "$VPS" sudo systemctl stop agenda

echo "3/4 Copiando a sessão para a VPS…"
rm -f perfil/SingletonLock perfil/SingletonSocket perfil/SingletonCookie
tar czf - --exclude='perfil/*/Cache' --exclude='perfil/*/Code Cache' --exclude='perfil/*/GPUCache' \
  --exclude='perfil/*/Service Worker/CacheStorage' perfil \
  | ssh "$VPS" "sudo bash -c 'cd $DESTINO && rm -rf perfil.novo && mkdir perfil.novo && tar xzf - -C perfil.novo --strip-components=1 && chown -R robo:robo perfil.novo && rm -rf perfil && mv perfil.novo perfil'"

echo "Religando o serviço…"
ssh "$VPS" sudo systemctl start agenda
PARADO=0

echo "4/4 Testando (depois de reiniciar, a primeira leitura da agenda leva alguns segundos; espero até 2 minutos)…"
# Roda na VPS: tenta de 5 em 5 segundos, por até 2 minutos (24 x 5 s).
# O primeiro "ok":false depois de reiniciar é normal e não conta como falha.
TESTE_REMOTO=$(cat <<'REMOTO'
read -r CHAVE
for i in $(seq 1 24); do
  R=$(curl -sS -X POST -H "Authorization: Bearer $CHAVE" -H "Content-Type: application/json" -d '{}' http://127.0.0.1:8787/api/v1/estado_do_acesso 2>/dev/null || true)
  if printf '%s' "$R" | grep -q '"dados":{"ok":true'; then exit 0; fi
  sleep 5
done
exit 1
REMOTO
)
# A chave segue pela entrada do ssh, não pela linha de comando.
if printf '%s\n' "$CHAVE_TESTE" | ssh "$VPS" "$TESTE_REMOTO"; then
  echo "Servidor da VPS respondeu ok."
else
  echo "FALHOU: em 2 minutos o acesso à agenda não ficou ok. Veja na VPS: journalctl -u agenda -n 50" >&2
  exit 1
fi

if curl -fsS -H "Authorization: Bearer $CHAVE_TESTE" -X POST -H "Content-Type: application/json" -d '{}' \
     "https://$DOMINIO/api/v1/estado_do_acesso" | grep -q '"dados":{"ok":true'; then
  echo "Pronto: sessão renovada e o endereço público responde ok."
else
  echo "A VPS está ok, mas o endereço público https://$DOMINIO não confirmou. Confira o proxy (Caddy/nginx)." >&2
  exit 1
fi
