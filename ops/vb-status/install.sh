#!/bin/sh
# Instala/actualiza vb-status en un VPS. Uso (desde la PC, en esta carpeta):
#   ssh <host> 'mkdir -p /usr/local/lib/vb-status' && scp collect.py vb-status-push install.sh <host>:/usr/local/lib/vb-status/
#   ssh <host> sh /usr/local/lib/vb-status/install.sh
# El token (SERVERS_REPORT_TOKEN de la app VentureByte en Coolify) va en /root/.vb-status-auth como
#   authorization: Bearer <token>
# y /etc/vb-status.conf se crea una sola vez a mano (ver README.md).
set -eu
cd /usr/local/lib/vb-status
chmod 755 collect.py vb-status-push
ln -sf /usr/local/lib/vb-status/vb-status-push /usr/local/bin/vb-status-push
cat > /etc/cron.d/vb-status <<'CRON'
# Estado del server para el panel de venturebyte.com.ar (pestaña Servidores) y /servidores de Orgabot
* * * * * root /usr/local/bin/vb-status-push 2>&1 | logger -t vb-status
CRON
chmod 644 /etc/cron.d/vb-status
echo "vb-status instalado"
