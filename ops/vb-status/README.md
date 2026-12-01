# vb-status — estado de los VPS

Cada VPS (venturebyte y venturebyte2) corre `vb-status-push` por cron cada minuto: `collect.py` arma un JSON
con CPU, RAM, disco, load, contenedores Docker (app de Coolify o proyecto de compose, dominio, CPU y RAM),
servicios systemd y los procesos del host que más RAM usan (solo el nombre, nunca los argumentos), y lo manda
a `POST https://www.venturebyte.com.ar/api/servers/report`.

Se lee en:
- **Panel** → `www.venturebyte.com.ar/tracker`, pestaña *Servidores* (solo admin).
- **Orgabot** → `/servidores` en Telegram (resumen) y `/servidores vb1` / `/servidores vb2` (detalle).

## Archivos en cada server

| Archivo | Qué es |
|---|---|
| `/usr/local/lib/vb-status/` | `collect.py`, `vb-status-push`, `install.sh` |
| `/etc/vb-status.conf` | `SERVER_ID`, `SERVER_LABEL`, `SERVER_ROLE`, `REPORT_URL`, `WATCH_UNITS`, `CADDYFILE` (opcional). `PARKED` (opcional): globs de contenedores dados de baja a propósito, para que parados no figuren como caídos. Valores **entre comillas**: el shell lo lee con `.` y un espacio sin comillas lo rompe |
| `/root/.vb-status-auth` (600) | `authorization: Bearer <SERVERS_REPORT_TOKEN>` |
| `/etc/cron.d/vb-status` | cron cada minuto; errores a syslog (`journalctl -t vb-status`) |

## Tokens (env de la app VentureByte en Coolify)

Los originales están en vb1, `/root/vb-status-secrets/{report,read}` (600). La API de Coolify no devuelve los valores.

- `SERVERS_REPORT_TOKEN` — con el que reportan los servers.
- `SERVERS_READ_TOKEN` — con el que lee Orgabot (`SERVERS_STATUS_TOKEN` en `/opt/orgabot/.env` de vb2).

## Actualizar el recolector

```bash
cd ops/vb-status
for h in venturebyte venturebyte2; do
  scp collect.py vb-status-push install.sh $h:/usr/local/lib/vb-status/ && ssh $h sh /usr/local/lib/vb-status/install.sh
done
```

Probar a mano: `ssh <host> vb-status-push` (sin salida = OK) o `ssh <host> python3 /usr/local/lib/vb-status/collect.py`.
