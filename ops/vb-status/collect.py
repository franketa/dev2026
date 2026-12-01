#!/usr/bin/env python3
"""Foto del estado de un server para el panel de VentureByte (pestaña Servidores) y el /servidores de Orgabot.

Imprime un JSON por stdout: uso de CPU/RAM/disco, contenedores Docker (con el nombre de la app en Coolify o en
compose, su dominio, CPU y RAM), servicios systemd y los procesos del host que más memoria usan.

No toca nada: solo lee /proc, `docker` y `systemctl`. De los procesos manda solo el nombre del ejecutable, nunca
la línea de comandos (puede llevar claves).
"""
import fnmatch
import json
import os
import re
import socket
import subprocess
import time

CONF = "/etc/vb-status.conf"


def conf():
    out = {}
    try:
        with open(CONF) as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    out[k.strip()] = v.strip().strip('"')
    except FileNotFoundError:
        pass
    return out


def run(cmd, timeout=20, env=None):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env)
        return r.stdout if r.returncode == 0 else ""
    except (OSError, subprocess.TimeoutExpired):
        return ""


def cpu_times():
    with open("/proc/stat") as f:
        parts = [int(x) for x in f.readline().split()[1:]]
    idle = parts[3] + (parts[4] if len(parts) > 4 else 0)
    return sum(parts), idle


def cpu_percent(interval=1.0):
    t1, i1 = cpu_times()
    time.sleep(interval)
    t2, i2 = cpu_times()
    dt = t2 - t1
    return round(100.0 * (1 - (i2 - i1) / dt), 1) if dt else 0.0


def meminfo():
    m = {}
    with open("/proc/meminfo") as f:
        for line in f:
            k, v = line.split(":", 1)
            m[k] = int(v.split()[0]) * 1024
    total, avail = m.get("MemTotal", 0), m.get("MemAvailable", 0)
    stotal, sfree = m.get("SwapTotal", 0), m.get("SwapFree", 0)
    return {"total": total, "used": total - avail}, {"total": stotal, "used": stotal - sfree}


def disk(path="/"):
    s = os.statvfs(path)
    total = s.f_blocks * s.f_frsize
    free = s.f_bavail * s.f_frsize
    return {"total": total, "used": total - free}


UNITS = {"b": 1, "kb": 1e3, "mb": 1e6, "gb": 1e9, "tb": 1e12, "kib": 1024, "mib": 1024**2, "gib": 1024**3, "tib": 1024**4}


def parse_size(s):
    m = re.match(r"([\d.]+)\s*([a-zA-Z]+)", s.strip())
    if not m:
        return 0
    return int(float(m.group(1)) * UNITS.get(m.group(2).lower(), 1))


def domains_from_labels(labels):
    hosts = []
    for k, v in labels.items():
        if re.fullmatch(r"caddy_\d+", k) and v.startswith("http"):
            hosts += [h.strip() for h in v.split(",")]
        elif k.startswith("traefik.http.routers.") and k.endswith(".rule"):
            hosts += ["https://" + h for h in re.findall(r"Host\(`([^`]+)`\)", v)]
    out = []
    for h in hosts:
        h = re.sub(r"^http://", "https://", h).rstrip("/")
        if h and h not in out:
            out.append(h)
    return out


def caddy_domains(path):
    """{contenedor: [dominios]} sacado de un Caddyfile a mano (vb2 no usa labels): sitio -> reverse_proxy."""
    out, site = {}, None
    try:
        lines = open(path).read().splitlines()
    except OSError:
        return out
    for line in lines:
        if not line.strip() or line.strip().startswith("#"):
            continue
        if not line[0].isspace():
            head = line.strip().rstrip("{").strip()
            site = head.split(",")[0].strip() if head and not head.startswith("(") else None
            continue
        m = re.match(r"\s*reverse_proxy\s+(.+)", line)
        if site and m:
            for up in m.group(1).split():
                host = re.sub(r"^https?://", "", up).split(":")[0]
                url = site if site.startswith("http") else "https://" + site
                if url not in out.setdefault(host, []):
                    out[host].append(url)
    return out


def describe(name, labels):
    """(app, componente, tipo) legibles para un contenedor."""
    res = labels.get("coolify.resourceName")
    ctype = labels.get("coolify.type")
    if res:
        if ctype == "service":
            return res, labels.get("coolify.service.subName") or labels.get("coolify.serviceName"), "coolify-service"
        if ctype == "database" or ctype is None and "postgres" in labels.get("com.docker.compose.image", ""):
            return res, "db", "coolify-db"
        return res, None, "coolify-" + (ctype or "app")
    if name.startswith("coolify"):
        return "Coolify", name, "coolify-infra"
    proj = labels.get("com.docker.compose.project")
    if proj:
        return proj, labels.get("com.docker.compose.service"), "compose"
    return name, None, "docker"


def containers(extra_domains):
    ids = run(["docker", "ps", "-aq"]).split()
    if not ids:
        return []
    try:
        info = json.loads(run(["docker", "inspect", *ids], timeout=40) or "[]")
    except json.JSONDecodeError:
        info = []
    stats = {}
    for line in run(["docker", "stats", "--no-stream", "--format", "{{json .}}"], timeout=40).splitlines():
        try:
            s = json.loads(line)
        except json.JSONDecodeError:
            continue
        used, _, limit = s.get("MemUsage", "").partition("/")
        stats[s.get("Name")] = {
            "cpu": float(s.get("CPUPerc", "0").rstrip("%") or 0),
            "mem": parse_size(used),
            "memLimit": parse_size(limit),
        }
    out = []
    for c in info:
        name = c.get("Name", "").lstrip("/")
        labels = (c.get("Config") or {}).get("Labels") or {}
        st = c.get("State") or {}
        app, comp, kind = describe(name, labels)
        image = (c.get("Config") or {}).get("Image", "")
        if image.startswith("sha256:"):
            image = image[7:19]
        item = {
            "name": name,
            "app": app,
            "component": comp,
            "kind": kind,
            "image": image[:80],
            "state": st.get("Status"),
            "health": (st.get("Health") or {}).get("Status"),
            "startedAt": st.get("StartedAt"),
            "finishedAt": st.get("FinishedAt"),
            "exitCode": st.get("ExitCode"),
            "restarts": c.get("RestartCount", 0),
            "domains": domains_from_labels(labels) + extra_domains.get(name, []),
        }
        item.update(stats.get(name, {}))
        out.append(item)
    out.sort(key=lambda x: (x["app"].lower(), x["component"] or ""))
    return out


def services(watch):
    out = []
    for unit in watch:
        state = run(["systemctl", "is-active", unit]).strip() or "inactive"
        out.append({"name": unit.removesuffix(".service"), "scope": "system", "active": state})
    env = dict(os.environ, XDG_RUNTIME_DIR="/run/user/0")
    raw = run(["systemctl", "--user", "list-units", "--type=service", "--all", "--no-legend", "--plain"], env=env)
    for line in raw.splitlines():
        p = line.split()
        if len(p) >= 4 and p[0].endswith(".service") and p[2] != "inactive":
            out.append({"name": p[0].removesuffix(".service"), "scope": "user", "active": p[2], "sub": p[3]})
    for line in run(["systemctl", "--failed", "--no-legend", "--plain"]).splitlines():
        p = line.split()
        if p and p[0].endswith(".service") and not any(s["name"] == p[0].removesuffix(".service") for s in out):
            out.append({"name": p[0].removesuffix(".service"), "scope": "system", "active": "failed"})
    return out


def top_processes(n=8):
    """Procesos del host agrupados por nombre del ejecutable (sin argumentos), los que más RAM usan."""
    agg = {}
    for line in run(["ps", "-eo", "comm=,rss=,pcpu="]).splitlines():
        p = line.rsplit(None, 2)
        if len(p) != 3:
            continue
        comm, rss, pcpu = p[0], int(p[1]) * 1024, float(p[2])
        a = agg.setdefault(comm, {"name": comm[:40], "count": 0, "mem": 0, "cpu": 0.0})
        a["count"] += 1
        a["mem"] += rss
        a["cpu"] = round(a["cpu"] + pcpu, 1)
    return sorted(agg.values(), key=lambda x: -x["mem"])[:n]


def main():
    c = conf()
    watch = [u for u in c.get("WATCH_UNITS", "docker ssh cron fail2ban").split() if u]
    # Contenedores dados de baja a propósito (PARKED, globs separados por espacio): si están parados no van
    # en "containers" (el panel y Orgabot los marcarían como caídos), sino aparte en "parked".
    globs = c.get("PARKED", "").split()
    all_c = containers(caddy_domains(c["CADDYFILE"]) if c.get("CADDYFILE") else {})
    is_parked = lambda x: x["state"] != "running" and any(fnmatch.fnmatch(x["name"], g) for g in globs)
    active = [x for x in all_c if not is_parked(x)]
    parked = [{"name": x["name"], "app": x["app"], "component": x["component"]} for x in all_c if is_parked(x)]
    mem, swap = meminfo()
    with open("/proc/uptime") as f:
        uptime = int(float(f.read().split()[0]))
    snap = {
        "id": c.get("SERVER_ID") or socket.gethostname(),
        "label": c.get("SERVER_LABEL") or socket.gethostname(),
        "role": c.get("SERVER_ROLE", ""),
        "hostname": socket.gethostname(),
        "collectedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "uptimeSec": uptime,
        "cpus": os.cpu_count(),
        "load": [round(x, 2) for x in os.getloadavg()],
        "cpu": cpu_percent(),
        "mem": mem,
        "swap": swap,
        "disk": disk("/"),
        "containers": active,
        "parked": parked,
        "services": services(watch),
        "processes": top_processes(),
    }
    print(json.dumps(snap, separators=(",", ":")))


if __name__ == "__main__":
    main()
