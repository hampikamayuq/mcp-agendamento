#!/bin/bash
# Refaz o login do robô no Doctoralia A PARTIR DO SEU COMPUTADOR e manda a sessão nova para a VPS.
#
# Por que não é automático: depois de "Entrar", o Doctoralia faz uma verificação anti-robô
# que não passa num navegador sem tela de servidor. Com uma pessoa na frente, passa.
#
# Uso (no computador, dentro desta pasta):   ./relogar-daqui.sh
#   1. Pergunta a senha do Doctoralia (não aparece ao digitar; não fica gravada).
#   2. Abre a janela, preenche e clica em Entrar. Se pedirem código, ele é buscado no
#      Gmail do robô pela VPS e digitado. Se aparecer uma verificação, resolva na janela.
#   3. Quando a agenda carrega, a janela fecha, a sessão vai para a VPS e é testada.
set -e
cd "$(dirname "$0")"
VPS="${VPS:-usuario@vps.exemplo}"
DESTINO="/home/robo/doctoralia-sync"

if [ -z "$DOCTORALIA_SENHA" ] && ! grep -q "^DOCTORALIA_SENHA=." .env 2>/dev/null; then
  read -rs -p "Senha do Doctoralia da conta do robô (não aparece ao digitar): " DOCTORALIA_SENHA; echo
  export DOCTORALIA_SENHA
fi

echo "1/3 Abrindo o Doctoralia…"
VPS="$VPS" node relogar-assistido.mjs

echo "2/3 Copiando a sessão para a VPS…"
rm -f perfil/SingletonLock perfil/SingletonSocket perfil/SingletonCookie
tar czf - --exclude='perfil/*/Cache' --exclude='perfil/*/Code Cache' --exclude='perfil/*/GPUCache' \
  --exclude='perfil/*/Service Worker/CacheStorage' perfil \
  | ssh "$VPS" "cd $DESTINO && exec 9>.rodando.lock && flock 9 && rm -rf perfil && tar xzf - && chown -R robo:robo perfil && rm -f .aviso-sessao"

echo "3/3 Testando na VPS…"
ssh "$VPS" "sudo -u robo -H bash -c 'cd $DESTINO && ./rodar.sh; tail -3 sync.log'"
