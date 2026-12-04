import Link from "next/link";
import { revalidatePath } from "next/cache";
import { Plus, ArrowRight } from "lucide-react";
import { avisoOk, avisoError } from "@/lib/aviso";
import { sql } from "@/lib/db";
import { requierePermiso, veCostos } from "@/lib/auth";
import { plata, plataCorta, fecha, numero, porcentaje } from "@/lib/format";
import { cotizacionDeHoy } from "@/lib/cotizacion";
import { guardarMovimiento } from "@/lib/caja";
import { CATEGORIA_APORTE_INVERSOR, CATEGORIA_PAGO_INVERSOR } from "@/lib/constantes";
import {
  Encabezado, KPI, GrillaKPI, Panel, PanelTitulo, Chip, Tabla, TH, TD,
  FilaVacia, Boton, Campo,
} from "@/components/ui";

export const dynamic = "force-dynamic";

/** Cómo se le dice a cada movimiento. «retiro» es plata que se le dio al inversor. */
const TIPOS_MOV: Record<string, { label: string; suma: boolean }> = {
  aporte:     { label: "Puso plata",       suma: true },
  retiro:     { label: "Se le pagó",       suma: false },
  compra:     { label: "Compra",           suma: false },
  venta:      { label: "Venta",            suma: true },
  prestamo:   { label: "Préstamo a otro",  suma: false },
  devolucion: { label: "Devolución",       suma: true },
};

const pct = (v: FormDataEntryValue | null) => Math.min(100, Math.max(0, Number(v || 0)));

export default async function Inversores() {
  const u = await requierePermiso("inversores");
  if (!veCostos(u)) {
    return <Panel><p className="text-[13px] text-[var(--c-tinta-media)] py-8 text-center">
      Tu perfil no tiene acceso al panel de inversores.</p></Panel>;
  }

  const [inv, pendientes, ultimos, cuentas] = await Promise.all([
    sql`SELECT i.id, i.nombre, i.tipo, i.contacto, i.participacion,
          COALESCE(SUM(CASE WHEN m.moneda='ARS' THEN
            CASE WHEN m.tipo IN ('aporte','venta','devolucion') THEN m.monto ELSE -m.monto END
            ELSE 0 END),0) AS saldo_ars,
          COALESCE(SUM(CASE WHEN m.moneda='USD' THEN
            CASE WHEN m.tipo IN ('aporte','venta','devolucion') THEN m.monto ELSE -m.monto END
            ELSE 0 END),0) AS saldo_usd,
          (SELECT count(*) FROM vehiculos v
           WHERE v.inversor_id = i.id AND v.estado NOT IN ('vendido','baja','promocion'))::int AS unidades,
          (SELECT COALESCE(SUM(x.costo_total),0) FROM v_vehiculos x
           WHERE x.inversor_id = i.id AND x.estado NOT IN ('vendido','baja','promocion')) AS capital
        FROM inversores i
        LEFT JOIN inversor_movimientos m ON m.inversor_id = i.id
        WHERE i.activo
        GROUP BY i.id, i.nombre, i.tipo, i.contacto, i.participacion
        ORDER BY i.tipo DESC, i.nombre`,
    sql`SELECT m.*, i.nombre AS de, c.nombre AS para
        FROM inversor_movimientos m
        JOIN inversores i ON i.id = m.inversor_id
        LEFT JOIN inversores c ON c.id = m.contraparte_id
        WHERE m.tipo = 'prestamo' AND NOT m.devuelto
        ORDER BY m.fecha`,
    sql`SELECT m.*, i.nombre AS inversor, v.dominio, cu.nombre AS cuenta
        FROM inversor_movimientos m
        JOIN inversores i ON i.id = m.inversor_id
        LEFT JOIN vehiculos v ON v.id = m.vehiculo_id
        LEFT JOIN caja_movimientos cm ON cm.id = m.caja_movimiento_id
        LEFT JOIN caja_cuentas cu ON cu.id = cm.cuenta_id
        ORDER BY m.fecha DESC, m.id DESC LIMIT 25`,
    sql`SELECT id, nombre, moneda FROM caja_cuentas WHERE activa ORDER BY principal DESC, posicion, id`,
  ]);

  const totalArs = inv.reduce((a: number, i: any) => a + Number(i.saldo_ars), 0);
  const totalCapital = inv.reduce((a: number, i: any) => a + Number(i.capital), 0);
  const totalUnidades = inv.reduce((a: number, i: any) => a + Number(i.unidades), 0);

  /* ------------------------------------------------------- los inversores */
  async function nuevoInversor(fd: FormData) {
    "use server";
    const usr = await requierePermiso("inversores");
    const nombre = String(fd.get("nombre") || "").trim();
    if (!nombre) return avisoError("Falta el nombre del inversor.");
    const [ya] = await sql`SELECT id, activo FROM inversores WHERE lower(nombre) = lower(${nombre})`;
    if (ya?.activo) return avisoError(`Ya hay un inversor que se llama ${nombre}.`);
    const tipo = fd.get("tipo") === "propio" ? "propio" : "externo";
    const contacto = String(fd.get("contacto") || "").trim() || null;
    const [i] = ya
      ? await sql`UPDATE inversores SET activo = true, tipo = ${tipo}, contacto = ${contacto},
                    participacion = ${pct(fd.get("participacion"))} WHERE id = ${ya.id} RETURNING id`
      : await sql`INSERT INTO inversores (nombre, tipo, contacto, participacion)
                  VALUES (${nombre}, ${tipo}, ${contacto}, ${pct(fd.get("participacion"))}) RETURNING id`;
    await sql`INSERT INTO auditoria (usuario_id, entidad, entidad_id, accion, detalle)
              VALUES (${usr.id}, 'inversor', ${i.id}, 'alta', ${nombre})`;
    revalidatePath("/inversores");
    await avisoOk(`${nombre} quedó cargado como inversor`);
  }

  async function guardarInversor(fd: FormData) {
    "use server";
    const usr = await requierePermiso("inversores");
    const id = Number(fd.get("id"));
    const nombre = String(fd.get("nombre") || "").trim();
    if (!id || !nombre) return avisoError("Falta el nombre del inversor.");
    const activo = fd.get("activo") === "on";
    if (!activo) {
      const [st] = await sql`SELECT count(*)::int AS n FROM vehiculos
                             WHERE inversor_id = ${id} AND estado NOT IN ('vendido','baja','promocion')`;
      if (st.n > 0) return avisoError(`Todavía tiene ${st.n} ${st.n === 1 ? "unidad" : "unidades"} en stock: no se puede dar de baja.`);
    }
    await sql`UPDATE inversores SET nombre = ${nombre},
                contacto = ${String(fd.get("contacto") || "").trim() || null},
                participacion = ${pct(fd.get("participacion"))}, activo = ${activo}
              WHERE id = ${id}`;
    await sql`INSERT INTO auditoria (usuario_id, entidad, entidad_id, accion, detalle)
              VALUES (${usr.id}, 'inversor', ${id}, ${activo ? "edicion" : "baja"}, ${nombre})`;
    revalidatePath("/inversores");
    await avisoOk(activo ? "Inversor guardado" : `${nombre} dado de baja`);
  }

  /* ------------------------------------------------------ los movimientos */
  async function nuevoMovimiento(fd: FormData) {
    "use server";
    const usr = await requierePermiso("inversores");
    const monto = Number(fd.get("monto") || 0);
    if (!(monto > 0)) return avisoError("Falta el monto.");
    const inversor = Number(fd.get("inversor"));
    if (!inversor) return avisoError("Elegí el inversor.");
    const tipo = String(fd.get("tipo"));
    if (!["aporte", "retiro", "prestamo", "devolucion"].includes(tipo)) return avisoError("Elegí qué pasó con la plata.");
    const f = String(fd.get("fecha") || "");
    if (!f) return avisoError("Falta la fecha.");
    const descripcion = String(fd.get("descripcion") || "").trim();
    const [quien] = await sql`SELECT nombre FROM inversores WHERE id = ${inversor}`;
    if (!quien) return avisoError("Ese inversor ya no está.");

    // Lo que pone y lo que se le paga es plata que pasa por la caja: con la
    // cuenta elegida queda en los dos lados con una sola carga.
    const cuentaId = Number(fd.get("cuenta") || 0);
    if (cuentaId && (tipo === "aporte" || tipo === "retiro")) {
      const [cuenta] = await sql`SELECT id, moneda FROM caja_cuentas WHERE id = ${cuentaId} AND activa`;
      if (!cuenta) return avisoError("Esa cuenta de caja no está activa.");
      const moneda = cuenta.moneda === "USD" ? "USD" : "ARS";
      const cotizacion = moneda === "USD" ? Number((await cotizacionDeHoy())?.valor || 0) : 1;
      if (!(cotizacion > 0)) return avisoError("Falta la cotización del dólar: cargala en Configuración.");
      await sql.begin((tx) => guardarMovimiento(tx, {
        fecha: f, tipo: tipo === "aporte" ? "ingreso" : "egreso", cuenta: cuentaId, destino: null,
        categoria: tipo === "aporte" ? CATEGORIA_APORTE_INVERSOR : CATEGORIA_PAGO_INVERSOR,
        descripcion: descripcion || (tipo === "aporte" ? `Aporte de ${quien.nombre}` : `Pago a ${quien.nombre}`),
        contraparte: quien.nombre, monto, moneda, cotizacion, equivalente: monto * cotizacion,
        forma_pago: "", vehiculos: [], tipoCosto: "Otro", inversor,
      }, usr.id));
      revalidatePath("/inversores");
      revalidatePath("/caja");
      return avisoOk(tipo === "aporte" ? "Aporte registrado: entró a la caja y quedó en su cuenta"
        : "Pago registrado: salió de la caja y quedó en su cuenta");
    }

    await sql`INSERT INTO inversor_movimientos (inversor_id, tipo, monto, moneda, descripcion, fecha, contraparte_id)
              VALUES (${inversor}, ${tipo}, ${monto},
                      ${fd.get("moneda") === "USD" ? "USD" : "ARS"}, ${descripcion}, ${f},
                      ${tipo === "prestamo" && fd.get("contraparte") ? Number(fd.get("contraparte")) : null})`;
    revalidatePath("/inversores");
    await avisoOk("Movimiento registrado (sin mover la caja)");
  }

  async function marcarDevuelta(fd: FormData) {
    "use server";
    await requierePermiso("inversores");
    await sql`UPDATE inversor_movimientos SET devuelto = true WHERE id = ${Number(fd.get("id"))}`;
    revalidatePath("/inversores");
    await avisoOk("Marcado como devuelto");
  }

  return (
    <>
      <Encabezado titulo="Inversores" detalle="Quién puso la plata de cada unidad, cuánto se le pagó y cómo está su cuenta." />

      <GrillaKPI cols={3}>
        <KPI label="Capital en unidades" valor={plataCorta(totalCapital)}
             detalle={`${numero(totalUnidades)} unidades activas`} />
        <KPI label="Saldo consolidado" valor={plataCorta(totalArs)} detalle="lo que pusieron menos lo que se les pagó" />
        <KPI label="Préstamos sin devolver" valor={numero(pendientes.length)}
             tono={pendientes.length > 0 ? "amarillo" : "verde"} />
      </GrillaKPI>

      {/* ---------------------------------------------------------- cuentas */}
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-6">
        {inv.length === 0 && (
          <Panel className="sm:col-span-2 lg:col-span-3">
            <p className="text-[13px] text-[var(--c-tinta-tenue)] py-6 text-center">
              Todavía no hay inversores cargados. Agregá el primero acá abajo.
            </p>
          </Panel>
        )}
        {inv.map((i: any) => (
          <Panel key={i.id}>
            <div className="flex items-start justify-between mb-3">
              <div>
                <h3 className="text-[14.5px] font-semibold">{i.nombre}</h3>
                <div className="flex flex-wrap gap-1.5 mt-1.5">
                  <Chip tono={i.tipo === "propio" ? "azul" : "violeta"}>
                    {i.tipo === "propio" ? "Capital propio" : "Inversor externo"}
                  </Chip>
                  {Number(i.participacion) > 0 && (
                    <Chip tono="gris">Se lleva el {porcentaje(i.participacion)} de la ganancia</Chip>
                  )}
                </div>
              </div>
              <Link href={`/vehiculos?inversor=${i.id}`} title="Ver sus unidades"
                className="text-[var(--c-tinta-tenue)] hover:text-[var(--c-primario)]">
                <ArrowRight size={16} />
              </Link>
            </div>
            <div className="space-y-1.5">
              <div className="flex justify-between text-[13px]">
                <span className="text-[var(--c-tinta-tenue)]">Saldo ARS</span>
                <span className={`tabular ${Number(i.saldo_ars) < 0 ? "text-[var(--c-rojo-alto)]" : "text-[var(--c-verde)]"}`}>
                  {plata(i.saldo_ars)}
                </span>
              </div>
              <div className="flex justify-between text-[13px]">
                <span className="text-[var(--c-tinta-tenue)]">Saldo USD</span>
                <span className={`tabular ${Number(i.saldo_usd) < 0 ? "text-[var(--c-rojo-alto)]" : "text-[var(--c-verde)]"}`}>
                  {plata(i.saldo_usd, "USD")}
                </span>
              </div>
              <div className="flex justify-between text-[13px] pt-1.5 border-t border-[var(--c-borde)]">
                <span className="text-[var(--c-tinta-tenue)]">Unidades activas</span>
                <span className="tabular">{i.unidades}</span>
              </div>
              <div className="flex justify-between text-[13px]">
                <span className="text-[var(--c-tinta-tenue)]">Capital invertido</span>
                <span className="tabular text-[var(--c-tinta-media)]">{plataCorta(i.capital)}</span>
              </div>
            </div>
            <details className="mt-3">
              <summary className="cursor-pointer text-[12.5px] text-[var(--c-enlace)] hover:underline">Editar</summary>
              <form action={guardarInversor} className="mt-3 space-y-2.5">
                <input type="hidden" name="id" value={i.id} />
                <Campo label="Nombre"><input name="nombre" required className="campo" defaultValue={i.nombre} /></Campo>
                <Campo label="Parte de la ganancia que se lleva (%)">
                  <input name="participacion" type="number" min="0" max="100" step="0.01" className="campo"
                    defaultValue={Number(i.participacion)} />
                </Campo>
                <Campo label="Contacto">
                  <input name="contacto" className="campo" defaultValue={i.contacto || ""} placeholder="Teléfono" />
                </Campo>
                <label className="flex items-center gap-2 text-[13px]">
                  <input type="checkbox" name="activo" defaultChecked className="h-4 w-4" /> Activo
                </label>
                <Boton tipo="submit" variante="suave">Guardar</Boton>
              </form>
            </details>
          </Panel>
        ))}
      </div>
      <p className="mt-2 text-[11.5px] text-[var(--c-tinta-tenue)] max-w-3xl leading-relaxed">
        El saldo es lo que el inversor puso menos lo que se le pagó. Si es negativo, se le dio más
        plata de la que puso (por ejemplo, su parte de la ganancia de una venta).
      </p>

      {/* --------------------------------------------- préstamos pendientes */}
      {pendientes.length > 0 && (
        <div className="mt-6">
          <h2 className="text-[15px] font-semibold mb-3">Préstamos pendientes de devolución</h2>
          <Tabla>
            <thead>
              <tr><TH>De</TH><TH>Para</TH><TH alinear="right">Monto</TH><TH>Descripción</TH><TH>Fecha</TH><TH></TH></tr>
            </thead>
            <tbody>
              {pendientes.map((p: any) => (
                <tr key={p.id} className="hover:bg-[var(--c-hover)]">
                  <TD className="font-medium">{p.de}</TD>
                  <TD>{p.para || "—"}</TD>
                  <TD alinear="right">{plata(p.monto, p.moneda)}</TD>
                  <TD className="text-[var(--c-tinta-media)]">{p.descripcion || "—"}</TD>
                  <TD className="text-[var(--c-tinta-media)]">{fecha(p.fecha)}</TD>
                  <TD alinear="right">
                    <form action={marcarDevuelta}>
                      <input type="hidden" name="id" value={p.id} />
                      <Boton tipo="submit" variante="suave">Marcar devuelta</Boton>
                    </form>
                  </TD>
                </tr>
              ))}
            </tbody>
          </Tabla>
        </div>
      )}

      <div className="grid lg:grid-cols-3 gap-4 mt-6">
        <div className="space-y-4">
          {inv.length > 0 && (
            <Panel>
              <PanelTitulo titulo="Registrar movimiento"
                detalle="Si elegís la cuenta, la plata entra o sale de la Caja en el mismo paso." />
              <form action={nuevoMovimiento} className="space-y-3">
                <Campo label="Inversor">
                  <select name="inversor" required className="campo">
                    {inv.map((i: any) => <option key={i.id} value={i.id}>{i.nombre}</option>)}
                  </select>
                </Campo>
                <Campo label="¿Qué pasó?">
                  <select name="tipo" className="campo" defaultValue="retiro">
                    <option value="retiro">Se le pagó (sale plata)</option>
                    <option value="aporte">Puso plata (entra plata)</option>
                    <option value="prestamo">Préstamo a otro inversor</option>
                    <option value="devolucion">Devolución de un préstamo</option>
                  </select>
                </Campo>
                <Campo label="Cuenta de caja">
                  <select name="cuenta" className="campo" defaultValue={cuentas[0]?.id ?? ""}>
                    {cuentas.map((c: any) => <option key={c.id} value={c.id}>{c.nombre} ({c.moneda})</option>)}
                    <option value="">No mover la caja (ya está cargado)</option>
                  </select>
                </Campo>
                <div className="grid grid-cols-2 gap-3">
                  <Campo label="Monto">
                    <input name="monto" type="number" step="0.01" min="0.01" required className="campo" />
                  </Campo>
                  <Campo label="Moneda (sin caja)">
                    <select name="moneda" className="campo">
                      <option value="ARS">Pesos</option><option value="USD">Dólares</option>
                    </select>
                  </Campo>
                </div>
                <Campo label="Descripción">
                  <input name="descripcion" className="campo" placeholder="Su parte de la venta del Corolla…" />
                </Campo>
                <Campo label="Contraparte (solo si es un préstamo)">
                  <select name="contraparte" className="campo">
                    <option value="">—</option>
                    {inv.map((i: any) => <option key={i.id} value={i.id}>{i.nombre}</option>)}
                  </select>
                </Campo>
                <Campo label="Fecha">
                  <input name="fecha" type="date" required className="campo"
                    defaultValue={new Date().toISOString().slice(0, 10)} />
                </Campo>
                <Boton tipo="submit"><Plus size={15} /> Registrar</Boton>
              </form>
              <p className="mt-3 pt-3 border-t border-[var(--c-borde)] text-[11.5px] text-[var(--c-tinta-tenue)] leading-relaxed">
                Con una cuenta de caja, la moneda es la de la cuenta. Pagarle a un inversor no es un gasto:
                no resta de la ganancia del mes.
              </p>
            </Panel>
          )}

          <Panel>
            <PanelTitulo titulo="Nuevo inversor"
              detalle="Quien pone plata para comprar unidades. Después se elige en la ficha de cada auto." />
            <form action={nuevoInversor} className="space-y-3">
              <Campo label="Nombre *">
                <input name="nombre" required className="campo" placeholder="Nombre y apellido" />
              </Campo>
              <Campo label="Tipo">
                <select name="tipo" className="campo" defaultValue="externo">
                  <option value="externo">Inversor externo (un tercero)</option>
                  <option value="propio">Capital propio (de la agencia)</option>
                </select>
              </Campo>
              <Campo label="Parte de la ganancia que se lleva (%)">
                <input name="participacion" type="number" min="0" max="100" step="0.01" className="campo"
                  defaultValue={0} />
              </Campo>
              <p className="text-[11.5px] text-[var(--c-tinta-tenue)] leading-relaxed -mt-1">
                Si un auto se compra a medias, poné 50: la mitad de lo que deje ese auto es de él y no
                cuenta como ganancia de la agencia.
              </p>
              <Campo label="Contacto">
                <input name="contacto" className="campo" placeholder="Teléfono" />
              </Campo>
              <Boton tipo="submit" variante="suave"><Plus size={15} /> Agregar inversor</Boton>
            </form>
          </Panel>
        </div>

        <div className="lg:col-span-2">
          <h2 className="text-[15px] font-semibold mb-3">Últimos movimientos</h2>
          <Tabla>
            <thead>
              <tr><TH>Fecha</TH><TH>Inversor</TH><TH>Qué pasó</TH><TH>Descripción</TH><TH alinear="right">Monto</TH></tr>
            </thead>
            <tbody>
              {ultimos.length === 0 && <FilaVacia cols={5} mensaje="Sin movimientos registrados." />}
              {ultimos.map((m: any) => {
                const t = TIPOS_MOV[m.tipo] || { label: m.tipo, suma: false };
                return (
                  <tr key={m.id} className="hover:bg-[var(--c-hover)]">
                    <TD className="text-[var(--c-tinta-media)]">{fecha(m.fecha)}</TD>
                    <TD className="font-medium">{m.inversor}</TD>
                    <TD><Chip tono={t.suma ? "verde" : "rojo"}>{t.label}</Chip></TD>
                    <TD className="text-[var(--c-tinta-media)]">
                      {m.descripcion || "—"}
                      {m.dominio && <span className="text-[var(--c-tinta-tenue)]"> · {m.dominio}</span>}
                      <div className="text-[11.5px] text-[var(--c-tinta-tenue)]">
                        {m.caja_movimiento_id
                          ? <Link href={`/caja/${m.caja_movimiento_id}`} className="hover:underline">Caja: {m.cuenta}</Link>
                          : "Sin mover la caja"}
                      </div>
                    </TD>
                    <TD alinear="right">{plata(m.monto, m.moneda)}</TD>
                  </tr>
                );
              })}
            </tbody>
          </Tabla>
          <p className="mt-2 text-[11.5px] text-[var(--c-tinta-tenue)] leading-relaxed">
            Un pago o un aporte que pasó por la caja se corrige o se borra desde la Caja (el lápiz del
            movimiento): se arregla acá solo.
          </p>
        </div>
      </div>
    </>
  );
}
