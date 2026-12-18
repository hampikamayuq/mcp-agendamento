#!/bin/bash
# Roda a sincronização uma vez, sem sobrepor execuções, e guarda o log.
# Agendado no cron:  */15 * * * * /caminho/doctoralia-sync/rodar.sh
#
# Se a sessão do Doctoralia caiu, AVISA POR E-MAIL (no máximo 1 aviso a cada 6 horas).
# O login não é refeito daqui: o Doctoralia tem verificação anti-robô que só passa com
# uma pessoa — quem recebe o aviso roda ./relogar-daqui.sh no computador.
cd "$(dirname "$0")"
NODE="${NODE:-$(command -v node || echo /usr/bin/node)}"
exec 9>.rodando.lock
flock -n 9 || exit 0

echo "=== $(date '+%F %T') ===" >> sync.log
timeout 300 "$NODE" sincronizar.mjs --gravar > .ultima.log 2>&1
STATUS=$?
cat .ultima.log >> sync.log

if [ $STATUS -ne 0 ]; then
  echo "FALHOU (código $STATUS)" >> sync.log
  if [ -z "$(find . -maxdepth 1 -name .aviso-sessao -mmin -360)" ]; then
    if grep -q "SESSAO_EXPIRADA" .ultima.log; then
      ASSUNTO="Robô Doctoralia: a sessão caiu — precisa logar de novo"
      TEXTO="A cópia da agenda do Doctoralia para o Google Calendar parou porque a sessão do robô no Doctoralia expirou.

Para voltar: no seu computador, na pasta ~/Projects/doctoralia-sync, rode ./relogar-daqui.sh, faça o login na janela que abrir (o código, se pedirem, chega no Gmail do robô), abra a agenda e feche a janela. O resto é automático.

Enquanto isso, o Google Calendar fica com a última cópia (sem as mudanças novas)."
    else
      ASSUNTO="Robô Doctoralia: a cópia da agenda falhou"
      TEXTO="A cópia da agenda do Doctoralia para o Google Calendar falhou. Últimas linhas do registro:

$(tail -5 .ultima.log | cut -c1-300)"
    fi
    "$NODE" avisar.mjs "$ASSUNTO" "$TEXTO" >> sync.log 2>&1 && touch .aviso-sessao
  fi
else
  rm -f .aviso-sessao
fi
rm -f .ultima.log
tail -n 2000 sync.log > sync.log.tmp && mv sync.log.tmp sync.log
