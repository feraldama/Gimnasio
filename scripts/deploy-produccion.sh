#!/usr/bin/env bash
# Deploy de Winners (este repo) a producción.
#
# Hace lo mismo que el procedimiento a mano de /opt/winners/LEEME.txt, en
# orden y sin saltearse pasos:
#
#   API  git archive de api/ → release nuevo en /opt/winners/releases/<sha>-<fecha>
#        → pnpm install --prod → si hay migraciones pendientes: respaldo de la
#        base (winners-respaldo) y migrate.js → current apunta al release nuevo
#        → reinicia winners-api. Si el servicio no levanta, vuelve solo al
#        release anterior (las migraciones aplicadas quedan: son aditivas).
#   WEB  build de client/ con VITE_API_URL=/api (desde PowerShell: Git Bash
#        convierte "/api" en una ruta de Windows) → controla que el bundle no
#        tenga rutas de Windows → respaldo de /srv/winners-web → reemplaza.
#
# Sube sólo lo que cambió desde lo que está en producción (api/ y/o client/),
# salvo que se pida --api o --web. Conserva los 10 releases de API más
# recientes (nunca borra el actual ni el anterior).
#
# Uso (Git Bash, desde cualquier carpeta del repo):
#   scripts/deploy-produccion.sh               muestra el plan, pide confirmar y sube
#   scripts/deploy-produccion.sh --simular     sólo muestra el plan
#   scripts/deploy-produccion.sh --si          sube sin pedir confirmación
#   scripts/deploy-produccion.sh --api --web   fuerza qué subir
#   scripts/deploy-produccion.sh --volver-atras [--si]
#                                              API al release anterior y web al
#                                              respaldo anterior (no deshace
#                                              migraciones)
#
# Requisitos:
#   - Estar en main, sin cambios sin commitear y con origin/main al día (lo
#     que se sube es exactamente lo que está en GitHub).
#   - scripts/deploy.env (no se commitea) con:
#       WINNERS_SSH=usuario@servidor
#   - La clave SSH en el agente de Windows: se usa el ssh/scp de Windows
#     (el de Git Bash no ve ese agente).
set -euo pipefail

RAIZ="$(git rev-parse --show-toplevel)"
cd "$RAIZ"

# ---------------------------------------------------------------- opciones
SIMULAR=0; SI=0; FORZAR_API=0; FORZAR_WEB=0; VOLVER=0
for a in "$@"; do
  case "$a" in
    --simular) SIMULAR=1 ;;
    --si) SI=1 ;;
    --api) FORZAR_API=1 ;;
    --web) FORZAR_WEB=1 ;;
    --volver-atras) VOLVER=1 ;;
    -h|--help) sed -n '2,38p' "$0"; exit 0 ;;
    *) echo "Opción desconocida: $a (ver --help)" >&2; exit 2 ;;
  esac
done

CONF="$RAIZ/scripts/deploy.env"
if [ ! -f "$CONF" ]; then
  echo "Falta scripts/deploy.env con WINNERS_SSH=usuario@servidor (no se commitea)." >&2
  exit 2
fi
# shellcheck disable=SC1090
. "$CONF"
: "${WINNERS_SSH:?scripts/deploy.env tiene que definir WINNERS_SSH}"
SSH_BIN="${SSH_BIN:-/c/Windows/System32/OpenSSH/ssh.exe}"
SCP_BIN="${SCP_BIN:-/c/Windows/System32/OpenSSH/scp.exe}"
SITIO="${WINNERS_URL:-https://winners.technow.com.py/}"

remoto() { "$SSH_BIN" -o BatchMode=yes "$WINNERS_SSH" "$@"; }
subir() { "$SCP_BIN" -o BatchMode=yes "$(cygpath -w "$1")" "$WINNERS_SSH:$2"; }
paso() { printf '\n==> %s\n' "$*"; }
confirmar() {
  [ "$SI" = 1 ] && return 0
  read -r -p "$1 [s/N] " r
  [ "$r" = "s" ] || [ "$r" = "S" ] || { echo "Cancelado."; exit 1; }
}

# ---------------------------------------------------------- volver atrás
if [ "$VOLVER" = 1 ]; then
  paso "Estado actual en producción"
  remoto 'echo "API actual:    $(readlink /opt/winners/current)"
          echo "API anterior:  $(cat /opt/winners/release-anterior 2>/dev/null || echo "(no registrado)")"
          echo "Web anterior:  $(cat /opt/winners/web-anterior 2>/dev/null || echo "(no registrado)")"'
  confirmar "¿Volver la API al release anterior y la web a su respaldo anterior?"
  remoto bash -s <<'REMOTO'
set -euo pipefail
ANT="$(cat /opt/winners/release-anterior 2>/dev/null || true)"
if [ -n "$ANT" ] && [ -d "$ANT" ]; then
  ACT="$(readlink /opt/winners/current)"
  ln -sfn "$ANT" /opt/winners/current
  echo "$ACT" > /opt/winners/release-anterior
  systemctl restart winners-api
  sleep 3
  echo "API: $(systemctl is-active winners-api) en $(readlink /opt/winners/current)"
else
  echo "API: no hay release anterior registrado; no se tocó."
fi
WEB="$(cat /opt/winners/web-anterior 2>/dev/null || true)"
if [ -n "$WEB" ] && [ -f "$WEB" ]; then
  OWN="$(stat -c %U:%G /srv/winners-web)"
  find /srv/winners-web -mindepth 1 -delete
  tar -xzf "$WEB" -C /srv/winners-web
  chown -R "$OWN" /srv/winners-web
  restorecon -R /srv/winners-web 2>/dev/null || true
  rm -f /opt/winners/web-release
  echo "Web: restaurada desde $WEB"
else
  echo "Web: no hay respaldo anterior registrado; no se tocó."
fi
echo "$(date '+%F %T') volver-atras" >> /opt/winners/deploys.log
REMOTO
  exit 0
fi

# ------------------------------------------------------------- controles
paso "Controles del repositorio"
RAMA="$(git rev-parse --abbrev-ref HEAD)"
[ "$RAMA" = "main" ] || { echo "Hay que estar en main (estás en $RAMA)." >&2; exit 1; }
if [ -n "$(git status --porcelain)" ]; then
  echo "Hay cambios sin commitear: se subiría algo distinto de lo commiteado." >&2
  git status --short >&2
  exit 1
fi
git fetch -q origin
if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
  echo "main local no coincide con origin/main: hacé push (o pull) primero." >&2
  exit 1
fi
SHA="$(git rev-parse --short HEAD)"
echo "A subir: $SHA $(git log -1 --format=%s)"

# ------------------------------------------------------------------ plan
paso "Lo que está en producción"
LEIDO="$(remoto 'basename "$(readlink /opt/winners/current)"; cat /opt/winners/web-release 2>/dev/null || echo "?"')"
REL_ACTUAL="$(echo "$LEIDO" | sed -n 1p | tr -d '\r')"
API_SHA="${REL_ACTUAL%%-*}"
WEB_SHA="$(echo "$LEIDO" | sed -n 2p | tr -d '\r')"
echo "API: $REL_ACTUAL"
echo "Web: ${WEB_SHA}"

cambio() { # $1 = sha en producción, $2 = carpeta
  if [ "$1" = "?" ] || ! git cat-file -e "$1^{commit}" 2>/dev/null; then
    echo "desconocido"
  elif [ -n "$(git diff --name-only "$1" HEAD -- "$2")" ]; then
    echo "si"
  else
    echo "no"
  fi
}
HACER_API=0; HACER_WEB=0
C_API="$(cambio "$API_SHA" api/)"
C_WEB="$(cambio "$WEB_SHA" client/)"
if [ "$FORZAR_API" = 1 ] || [ "$FORZAR_WEB" = 1 ]; then
  HACER_API=$FORZAR_API; HACER_WEB=$FORZAR_WEB
else
  [ "$C_API" != "no" ] && HACER_API=1
  [ "$C_WEB" != "no" ] && HACER_WEB=1
fi

paso "Plan"
echo "API: $([ $HACER_API = 1 ] && echo SUBIR || echo "no cambia") (cambios en api/: $C_API)"
echo "Web: $([ $HACER_WEB = 1 ] && echo SUBIR || echo "no cambia") (cambios en client/: $C_WEB)"
if [ "$HACER_API" = 1 ] && [ "$C_API" = "si" ]; then
  NUEVAS="$(git diff --name-only --diff-filter=A "$API_SHA" HEAD -- api/migrations/ || true)"
  if [ -n "$NUEVAS" ]; then
    echo "Migraciones nuevas (se respalda la base antes de aplicarlas):"
    echo "$NUEVAS" | sed 's/^/  /'
  else
    echo "Migraciones nuevas: ninguna"
  fi
fi
if [ "$HACER_API" = 0 ] && [ "$HACER_WEB" = 0 ]; then
  echo "Producción ya tiene $SHA. Nada para subir."
  exit 0
fi
[ "$SIMULAR" = 1 ] && { echo; echo "(--simular: no se subió nada)"; exit 0; }
confirmar "¿Subir $SHA a producción?"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
TS="$(date +%Y%m%d%H%M%S)"

# ------------------------------------------------------------------- API
if [ "$HACER_API" = 1 ]; then
  REL="$SHA-$TS"
  paso "API: release $REL"
  git archive --format=tar -o "$TMP/api.tar" HEAD:api
  subir "$TMP/api.tar" "/tmp/api-$REL.tar"
  remoto bash -s -- "$REL" <<'REMOTO'
set -euo pipefail
REL="$1"
D="/opt/winners/releases/$REL"
PREV="$(readlink /opt/winners/current)"
mkdir -p "$D"
tar -xf "/tmp/api-$REL.tar" -C "$D"
rm -f "/tmp/api-$REL.tar"
chown -R winners:winners "$D"
cd "$D"
sudo -u winners -H env HOME=/opt/winners pnpm install --prod --frozen-lockfile 2>&1 | tail -1
set -a; . /opt/winners/shared/.env; set +a
PEND="$(sudo -E -u winners node scripts/migrate.js --status 2>&1 | grep -c PENDIENTE || true)"
if [ "$PEND" -gt 0 ]; then
  echo "Migraciones pendientes: $PEND. Respaldo de la base:"
  /usr/local/bin/winners-respaldo 2>&1 | tail -2
  ls -t /var/backups/winners | grep dump | head -1
  sudo -E -u winners node scripts/migrate.js 2>&1 | tail -3
else
  echo "Sin migraciones pendientes."
fi
ln -sfn "$D" /opt/winners/current
systemctl restart winners-api
sleep 4
if [ "$(systemctl is-active winners-api)" != "active" ]; then
  echo "winners-api NO levantó: vuelvo a $PREV" >&2
  journalctl -u winners-api -n 20 --no-pager >&2 || true
  ln -sfn "$PREV" /opt/winners/current
  systemctl restart winners-api
  sleep 3
  echo "API restaurada: $(systemctl is-active winners-api) en $PREV" >&2
  exit 1
fi
echo "$PREV" > /opt/winners/release-anterior
echo "API activa en $D (anterior: $PREV)"
journalctl -u winners-api -n 3 --no-pager | tail -3
# Releases viejos: quedan los 10 más nuevos, nunca el actual ni el anterior.
cd /opt/winners/releases
ls -1t | tail -n +11 | while read -r viejo; do
  [ "/opt/winners/releases/$viejo" = "$D" ] && continue
  [ "/opt/winners/releases/$viejo" = "$PREV" ] && continue
  rm -rf -- "/opt/winners/releases/$viejo"
  echo "Release viejo borrado: $viejo"
done
echo "$(date '+%F %T') api $REL (anterior $(basename "$PREV"))" >> /opt/winners/deploys.log
REMOTO
fi

# ------------------------------------------------------------------- WEB
if [ "$HACER_WEB" = 1 ]; then
  paso "Web: build de $SHA"
  CLI="$(cygpath -w "$RAIZ/client")"
  MSYS_NO_PATHCONV=1 powershell.exe -NoProfile -Command "
    Set-Location '$CLI'
    \$env:VITE_API_URL = '/api'
    node node_modules/typescript/bin/tsc -b
    if (\$LASTEXITCODE -ne 0) { exit 1 }
    node node_modules/vite/bin/vite.js build
    exit \$LASTEXITCODE
  " | tail -3
  if grep -rlq -e "Archivos de programa" -e "Program Files" client/dist/assets; then
    echo "El bundle tiene una ruta de Windows en vez de /api: no se sube." >&2
    exit 1
  fi
  tar --force-local -czf "$TMP/web.tgz" -C client/dist .
  subir "$TMP/web.tgz" "/tmp/web-$TS.tgz"
  remoto bash -s -- "$TS" "$SHA" <<'REMOTO'
set -euo pipefail
TS="$1"; SHA="$2"
B="/var/backups/winners/web-antes-$TS.tgz"
tar -czf "$B" -C /srv/winners-web .
OWN="$(stat -c %U:%G /srv/winners-web)"
find /srv/winners-web -mindepth 1 -delete
tar -xzf "/tmp/web-$TS.tgz" -C /srv/winners-web
rm -f "/tmp/web-$TS.tgz"
chown -R "$OWN" /srv/winners-web
restorecon -R /srv/winners-web 2>/dev/null || true
echo "$SHA" > /opt/winners/web-release
echo "$B" > /opt/winners/web-anterior
echo "Web reemplazada. Respaldo de la anterior: $B"
echo "$(date '+%F %T') web $SHA (respaldo $B)" >> /opt/winners/deploys.log
REMOTO
  CODIGO="$(curl -s -o /dev/null -w '%{http_code}' "$SITIO" || true)"
  echo "El sitio responde: $CODIGO"
  [ "$CODIGO" = "200" ] || { echo "El sitio no responde 200: revisar. Para volver: --volver-atras" >&2; exit 1; }
fi

paso "Listo: $SHA en producción"
echo "Para volver atrás: scripts/deploy-produccion.sh --volver-atras"
