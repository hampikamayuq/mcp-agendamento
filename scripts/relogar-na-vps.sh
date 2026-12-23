#!/bin/bash
# Refaz o login do robô no Doctoralia NA PRÓPRIA VPS, pela área de trabalho remota (XRDP).
#
# Abre o Google Chrome COMUM no perfil do robô: o Doctoralia recusa o login num Chrome
# controlado por automação (Playwright), mas aceita no Chrome normal. A opção
# --password-store=basic é obrigatória: é com ela que o servidor lê os cookies depois.
#
# Uso, num terminal DENTRO da área de trabalho remota (não por SSH):
#   sudo /home/robo/mcp-agendamento/scripts/relogar-na-vps.sh
#   1. O serviço da agenda é parado e o Chrome abre na página do Doctoralia.
#   2. Faça o login. Quando a agenda aparecer, FECHE a janela.
#   3. O serviço volta e a primeira leitura é conferida (até 2,5 minutos).
#
# Por SSH, como root, também funciona se houver uma sessão remota aberta:
#   DISPLAY=:10.0 DONO=usuario_da_sessao ./scripts/relogar-na-vps.sh
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
if [ "$(id -u)" != 0 ]; then exec sudo --preserve-env=DISPLAY "$0" "$@"; fi
if [ -z "$DISPLAY" ]; then
  echo "Erro: rode num terminal da área de trabalho remota, ou informe DISPLAY e DONO." >&2
  exit 1
fi
PERFIL="$(cd "$(dirname "$0")/.." && pwd)/perfil"
DONO="${DONO:-${SUDO_USER:?informe DONO, o usuário dono da sessão gráfica}}"
AUT="/home/$DONO/.Xauthority"

echo "1/3 Parando o serviço da agenda..."
systemctl stop agenda
sudo -u "$DONO" env DISPLAY="$DISPLAY" XAUTHORITY="$AUT" xhost +SI:localuser:robo >/dev/null
rm -f "$PERFIL"/Singleton*
echo "2/3 Chrome aberto. Faça o login no Doctoralia e, quando a agenda aparecer, FECHE a janela."
sudo -u robo env DISPLAY="$DISPLAY" HOME=/home/robo timeout 1500 google-chrome \
  --user-data-dir="$PERFIL" --password-store=basic --no-first-run --no-default-browser-check \
  --lang=pt-BR --start-maximized "https://docplanner.doctoralia.com.br/#/calendar-clinic/day" >/dev/null 2>&1
sudo -u "$DONO" env DISPLAY="$DISPLAY" XAUTHORITY="$AUT" xhost -SI:localuser:robo >/dev/null
echo "3/3 Ligando o serviço e conferindo a primeira leitura..."
systemctl start agenda
LINHA=""
for _ in $(seq 1 30); do
  sleep 5
  LINHA=$(journalctl -u agenda --since "-3min" --no-pager | grep "aquecimento:" | tail -1)
  [ -n "$LINHA" ] && break
done
case "$LINHA" in
  *"aquecimento: ok"*) echo "Pronto: sessão renovada e a agenda voltou a ler o Doctoralia." ;;
  "") echo "O serviço voltou, mas ainda não leu. Confira o estado_do_acesso em 2 minutos."; exit 1 ;;
  *) echo "O login não ficou gravado (a sessão continua caída). Rode de novo."; exit 1 ;;
esac
