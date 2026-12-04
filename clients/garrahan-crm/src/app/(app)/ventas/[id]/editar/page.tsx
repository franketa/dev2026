import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { Trash2 } from "lucide-react";
import { avisoOk, avisoError, SIN_PERMISO } from "@/lib/aviso";
import { sql } from "@/lib/db";
import { requierePermiso } from "@/lib/auth";
import { plata, fecha } from "@/lib/format";
import { MEDIOS_PAGO, ESTADOS_LEAD } from "@/lib/constantes";
import { recalcularSaldo, sincronizarAuto, liberarNroBoleto, nroVenta } from "@/lib/ventas";
import { clientesParaVenta, guardarCliente } from "@/lib/clientes";
import CamposCliente from "@/components/campos-cliente";
import { Encabezado, Panel, PanelTitulo, Boton, Campo, Tabla, TH, TD, FilaVacia, Chip } from "@/components/ui";

export const dynamic = "force-dynamic";

const iso = (d: any) => (d ? new Date(d).toISOString().slice(0, 10) : "");

/** El dueño corrige lo que se cargó mal. Todo queda en Auditoría. */
async function soloDueno() {
  const u = await requierePermiso("ventas");
  return u.rol === "dueno" ? u : null;
}

/**
 * Corregir una venta: sus datos, los cobros cargados de más y, si la venta
 * entera se cargó por error (por ejemplo, repetida), borrarla. Lo que se
 * quita de la venta sale también de la caja.
 */
export default async function CorregirVenta({ params }: { params: Promise<any> }) {
  const u = await requierePermiso("ventas");
  if (u.rol !== "dueno") {
    return <Panel><p className="text-[13px] text-[var(--c-tinta-media)] py-8 text-center">
      Solo el dueño puede corregir una venta.</p></Panel>;
  }
  const id = Number((await params).id) || 0;
  const [v] = await sql`SELECT vt.*, x.marca, x.modelo, x.anio FROM ventas vt
                        JOIN vehiculos x ON x.id = vt.vehiculo_id WHERE vt.id = ${id}`;
  if (!v) notFound();

  const nro = nroVenta({ id, nro_boleto: v.nro_boleto });
  const [pagos, clientes, vendedores, sucursales, cuentas] = await Promise.all([
    // La cuenta a la que entró cada cobro, con la misma regla que usa Quitar.
    sql`SELECT p.*, mc.cuenta_id, mc.cuenta
        FROM venta_pagos p
        LEFT JOIN LATERAL (
          SELECT m.cuenta_id, c.nombre AS cuenta FROM caja_movimientos m JOIN caja_cuentas c ON c.id = m.cuenta_id
          WHERE m.venta_pago_id = p.id
             OR (m.venta_pago_id IS NULL AND m.venta_id = p.venta_id AND m.tipo = 'ingreso'
                 AND m.monto = p.monto AND m.moneda = p.moneda AND m.fecha = p.fecha)
          ORDER BY (m.venta_pago_id IS NOT NULL) DESC, m.id LIMIT 1) mc ON true
        WHERE p.venta_id = ${id} ORDER BY p.fecha, p.id`,
    clientesParaVenta(sql),
    sql`SELECT id, nombre FROM usuarios
        WHERE (activo AND rol IN ('vendedor','gerente','dueno')) OR id = ${v.vendedor_id ?? 0} ORDER BY nombre`,
    sql`SELECT id, nombre FROM sucursales WHERE activa OR id = ${v.sucursal_id ?? 0} ORDER BY nombre`,
    sql`SELECT id, nombre, moneda FROM caja_cuentas WHERE activa ORDER BY principal DESC, posicion, id`,
  ]);

  /* ------------------------------------------------------------- datos */
  async function guardar(fd: FormData) {
    "use server";
    const usr = await soloDueno();
    if (!usr) return avisoError(SIN_PERMISO);
    const num = (k: string) => {
      const x = String(fd.get(k) ?? "").trim();
      return x === "" ? null : Number(x);
    };
    const precio = num("precio") ?? 0;
    if (!(precio > 0)) return avisoError("Falta el precio.");
    const fechaVenta = String(fd.get("fecha") || "");
    if (!fechaVenta) return avisoError("Falta la fecha.");
    const facturado = String(fd.get("facturado") || "pendiente");
    const nro = num("nro_boleto");
    if (nro !== null) {
      if (!(nro > 0) || !Number.isInteger(nro)) return avisoError("El número de boleto tiene que ser un número entero.");
      const [otra] = await sql`SELECT id FROM ventas WHERE nro_boleto = ${nro} AND id <> ${id}`;
      if (otra) return avisoError(`El N° ${nro} ya es de otra venta.`);
    }

    const [antes] = await sql`SELECT * FROM ventas WHERE id = ${id}`;
    await sql.begin(async (tx) => {
      const clienteId = await guardarCliente(tx, fd);
      await tx`UPDATE ventas SET
                 nro_boleto = COALESCE(${nro}, nro_boleto),
                 fecha = ${fechaVenta}, cliente_id = ${clienteId}, vendedor_id = ${num("vendedor_id")},
                 sucursal_id = ${num("sucursal_id")}, precio = ${precio}, descuento = ${num("descuento") ?? 0},
                 comision = ${num("comision") ?? 0}, facturado = ${facturado},
                 observaciones = ${String(fd.get("observaciones") || "").trim() || null}
               WHERE id = ${id}`;
      await recalcularSaldo(id, tx);
      await tx`INSERT INTO auditoria (usuario_id, entidad, entidad_id, accion, detalle)
               VALUES (${usr.id}, 'venta', ${id}, 'corregir',
                       ${`Antes: ${iso(antes.fecha)} · precio ${plata(antes.precio)} · descuento ${plata(antes.descuento)} · ` +
                         `boleto N° ${antes.nro_boleto ?? "—"} · cliente #${antes.cliente_id ?? "—"} · vendedor #${antes.vendedor_id ?? "—"} · comisión ${plata(antes.comision)}`})`;
    });
    revalidatePath(`/ventas/${id}`);
    await avisoOk("Venta corregida");
    redirect(`/ventas/${id}`);
  }

  /* --------------------------------------------------------- un cobro */
  async function quitarPago(fd: FormData) {
    "use server";
    const usr = await soloDueno();
    if (!usr) return avisoError(SIN_PERMISO);
    const pagoId = Number(fd.get("pago") || 0);
    const [p] = await sql`SELECT * FROM venta_pagos WHERE id = ${pagoId} AND venta_id = ${id}`;
    if (!p) return avisoError("Ese cobro ya no está.");
    await sql.begin(async (tx) => {
      // El ingreso de caja de este cobro. Los cargados antes de que se
      // guardara el vínculo se reconocen por venta, monto, moneda y fecha.
      const [mov] = await tx`
        SELECT id FROM caja_movimientos
        WHERE venta_pago_id = ${p.id}
           OR (venta_pago_id IS NULL AND venta_id = ${id} AND tipo = 'ingreso'
               AND monto = ${p.monto} AND moneda = ${p.moneda} AND fecha = ${p.fecha})
        ORDER BY (venta_pago_id IS NOT NULL) DESC, id LIMIT 1`;
      if (mov) await tx`DELETE FROM caja_movimientos WHERE id = ${mov.id}`;
      await tx`DELETE FROM venta_pagos WHERE id = ${p.id}`;
      if (p.es_sena) {
        await tx`UPDATE ventas SET sena = GREATEST(0, sena - ${Number(p.monto) * Number(p.cotizacion || 1)})
                 WHERE id = ${id}`;
      }
      await recalcularSaldo(id, tx);
      await tx`INSERT INTO auditoria (usuario_id, entidad, entidad_id, accion, detalle)
               VALUES (${usr.id}, 'venta', ${id}, 'quitar_cobro',
                       ${`${MEDIOS_PAGO[p.medio] || p.medio} ${plata(p.monto, p.moneda)} del ${fecha(p.fecha)}` +
                         (mov ? " · salió de la caja" : " · no estaba en caja")})`;
    });
    revalidatePath(`/ventas/${id}`);
    revalidatePath("/caja");
    await avisoOk("Cobro quitado de la venta y de la caja");
  }

  /**
   * El cobro entró a una cuenta equivocada (por ejemplo, quedó la que venía
   * elegida): se pasa a la correcta sin quitarlo y volver a cargarlo.
   */
  async function moverPago(fd: FormData) {
    "use server";
    const usr = await soloDueno();
    if (!usr) return avisoError(SIN_PERMISO);
    const pagoId = Number(fd.get("pago") || 0);
    const cuentaId = Number(fd.get("cuenta") || 0);
    const [p] = await sql`SELECT * FROM venta_pagos WHERE id = ${pagoId} AND venta_id = ${id}`;
    if (!p) return avisoError("Ese cobro ya no está.");
    const [cuenta] = await sql`SELECT id, nombre, moneda FROM caja_cuentas WHERE id = ${cuentaId} AND activa`;
    if (!cuenta) return avisoError("Elegí la cuenta.");
    const [mov] = await sql`
      SELECT m.id, m.cuenta_id, m.moneda, c.nombre AS cuenta FROM caja_movimientos m
      JOIN caja_cuentas c ON c.id = m.cuenta_id
      WHERE m.venta_pago_id = ${p.id}
         OR (m.venta_pago_id IS NULL AND m.venta_id = ${id} AND m.tipo = 'ingreso'
             AND m.monto = ${p.monto} AND m.moneda = ${p.moneda} AND m.fecha = ${p.fecha})
      ORDER BY (m.venta_pago_id IS NOT NULL) DESC, m.id LIMIT 1`;
    if (!mov) return avisoError("Ese cobro no entró a la caja: no hay nada que cambiar de cuenta.");
    if (Number(mov.cuenta_id) === cuentaId) return avisoError(`Ya está en ${cuenta.nombre}.`);
    if (cuenta.moneda !== mov.moneda) {
      return avisoError(`El cobro es en ${mov.moneda === "USD" ? "dólares" : "pesos"}: elegí una cuenta de esa moneda.`);
    }
    await sql.begin(async (tx) => {
      // De paso queda atado a su cobro, si era de los cargados antes del vínculo.
      await tx`UPDATE caja_movimientos SET cuenta_id = ${cuentaId}, venta_pago_id = ${p.id} WHERE id = ${mov.id}`;
      await tx`INSERT INTO auditoria (usuario_id, entidad, entidad_id, accion, detalle)
               VALUES (${usr.id}, 'venta', ${id}, 'mover_cobro',
                       ${`${MEDIOS_PAGO[p.medio] || p.medio} ${plata(p.monto, p.moneda)} del ${fecha(p.fecha)}: ` +
                         `${mov.cuenta} → ${cuenta.nombre}`})`;
    });
    revalidatePath(`/ventas/${id}`);
    revalidatePath("/caja");
    await avisoOk(`Cobro pasado a ${cuenta.nombre}`);
  }

  /* ------------------------------------------------------ la venta entera */
  async function borrar() {
    "use server";
    const usr = await soloDueno();
    if (!usr) return avisoError(SIN_PERMISO);
    const [vt] = await sql`SELECT * FROM ventas WHERE id = ${id}`;
    if (!vt) return avisoError("Esa venta ya no está.");
    let estadoAuto = "";
    await sql.begin(async (tx) => {
      const [caja] = await tx`SELECT COALESCE(SUM(equivalente_ars), 0) AS total, count(*)::int AS n
                              FROM caja_movimientos WHERE venta_id = ${id}`;
      await tx`DELETE FROM caja_movimientos WHERE venta_id = ${id}`;
      await tx`DELETE FROM cobranzas WHERE venta_id = ${id}`;
      // Pagos, financiación y postventa se van con la venta (ON DELETE CASCADE).
      await tx`DELETE FROM ventas WHERE id = ${id}`;
      // Si era la última, su número queda libre para la próxima venta.
      await liberarNroBoleto(vt.nro_boleto, tx);
      estadoAuto = await sincronizarAuto(vt.vehiculo_id, tx);

      if (vt.lead_id) {
        const [otra] = await tx`SELECT 1 FROM ventas WHERE lead_id = ${vt.lead_id} AND estado <> 'cancelada'`;
        if (!otra) {
          await tx`UPDATE leads SET estado = 'en_negociacion', etapa = ${ESTADOS_LEAD.en_negociacion?.etapa || "negociacion"},
                                    actualizado_en = now() WHERE id = ${vt.lead_id}`;
        }
        await tx`INSERT INTO lead_interacciones (lead_id, tipo, detalle, usuario_id)
                 VALUES (${vt.lead_id}, 'nota', ${"Se borró la venta N° " + (vt.nro_boleto ?? id) + ", cargada por error"}, ${usr.id})`;
      }
      await tx`INSERT INTO auditoria (usuario_id, entidad, entidad_id, accion, detalle)
               VALUES (${usr.id}, 'venta', ${id}, 'borrar',
                       ${`${iso(vt.fecha)} · ${vt.estado} · precio ${plata(vt.precio)} · ` +
                         `${caja.n} movimientos de caja por ${plata(caja.total)} borrados`})`;
    });
    revalidatePath("/ventas");
    revalidatePath("/caja");
    await avisoOk(`Venta N° ${vt.nro_boleto ?? id} borrada. ` + (estadoAuto === "disponible" ? "La unidad volvió al stock y a la web."
      : estadoAuto === "vendido" ? "La unidad sigue vendida por la otra venta." : "La unidad sigue señada por la otra venta."));
    redirect("/ventas");
  }

  return (
    <>
      <Encabezado volver={`/ventas/${id}`} titulo={`Corregir venta N° ${nro}`}
        detalle={`${v.marca} ${v.modelo} ${v.anio || ""}. Lo que cambies queda en Auditoría con cómo estaba antes.`} />

      <div className="space-y-4 max-w-5xl">
        <Panel>
          <PanelTitulo titulo="Datos de la venta"
            detalle="Si cambia el precio o el descuento, el saldo a cobrar se recalcula solo." />
          <form action={guardar} className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Campo label="Fecha">
              <input name="fecha" type="date" required className="campo" defaultValue={iso(v.fecha)} />
            </Campo>
            <Campo label="N° de venta y de boleto">
              <input name="nro_boleto" type="number" min="1" step="1" className="campo"
                defaultValue={v.nro_boleto ?? ""} />
            </Campo>
            <Campo label="Vendedor">
              <select name="vendedor_id" className="campo" defaultValue={v.vendedor_id ?? ""}>
                <option value="">Sin asignar</option>
                {vendedores.map((x: any) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
              </select>
            </Campo>
            <Campo label="Precio">
              <input name="precio" type="number" step="0.01" min="0" required className="campo"
                defaultValue={Number(v.precio)} />
            </Campo>
            <Campo label="Descuento">
              <input name="descuento" type="number" step="0.01" min="0" className="campo"
                defaultValue={Number(v.descuento)} />
            </Campo>
            <Campo label="Comisión del vendedor">
              <input name="comision" type="number" step="0.01" min="0" className="campo"
                defaultValue={Number(v.comision)} />
            </Campo>
            <Campo label="Facturado">
              <select name="facturado" className="campo" defaultValue={v.facturado || "pendiente"}>
                <option value="pendiente">Pendiente</option>
                <option value="si">Sí</option>
                <option value="no">No</option>
                <option value="exento">Exento</option>
              </select>
            </Campo>
            <Campo label="Sucursal">
              <select name="sucursal_id" className="campo" defaultValue={v.sucursal_id ?? ""}>
                <option value="">—</option>
                {sucursales.map((s: any) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
            </Campo>
            <Campo label="Observaciones" ancho="sm:col-span-2 lg:col-span-3">
              <input name="observaciones" className="campo" defaultValue={v.observaciones ?? ""} />
            </Campo>
            <div className="sm:col-span-2 lg:col-span-4 pt-4 border-t border-[var(--c-borde)]">
              <span className="etiqueta block mb-3">El comprador (sale así en el boleto)</span>
              <CamposCliente clientes={clientes as any} inicial={v.cliente_id ?? null} />
            </div>
            <div className="sm:col-span-2 lg:col-span-4 flex gap-2">
              <Boton tipo="submit">Guardar cambios</Boton>
              <Boton href={`/ventas/${id}`} variante="fantasma">Cancelar</Boton>
            </div>
          </form>
          <p className="mt-4 pt-3 border-t border-[var(--c-borde)] text-[11.5px] text-[var(--c-tinta-tenue)]">
            El estado de la operación (reserva, completada, cancelada) y el trámite se cambian desde la venta.
          </p>
        </Panel>

        <Panel padding={false}>
          <div className="p-5 pb-0">
            <PanelTitulo titulo="Cobros"
              detalle="Si un cobro entró a la cuenta equivocada, pasalo a la correcta. Si se cargó de más, quitalo: sale de la venta y de la caja, y el saldo se recalcula." />
          </div>
          <Tabla className="border-0 rounded-none bg-transparent">
            <thead>
              <tr><TH>Medio</TH><TH>Fecha</TH><TH>Entró a</TH><TH alinear="right">Monto</TH><TH /></tr>
            </thead>
            <tbody>
              {pagos.length === 0 && <FilaVacia cols={5} mensaje="Esta venta no tiene cobros." />}
              {pagos.map((p: any) => (
                <tr key={p.id}>
                  <TD className="font-medium">
                    {p.medio === "permuta" ? "Usado en parte de pago" : MEDIOS_PAGO[p.medio] || p.medio}
                    {p.es_sena && <span className="ml-2"><Chip tono="azul">Seña</Chip></span>}
                  </TD>
                  <TD className="text-[var(--c-tinta-media)]">{fecha(p.fecha)}</TD>
                  <TD className="text-[var(--c-tinta-media)]">
                    {!p.cuenta_id ? "No entró a caja" : (
                      <form action={moverPago} className="flex items-center gap-2">
                        <input type="hidden" name="pago" value={p.id} />
                        <select name="cuenta" defaultValue={p.cuenta_id} aria-label="Cuenta a la que entró"
                          className="campo py-1 w-auto min-w-[150px] text-[12.5px]">
                          {/* La cuenta actual va siempre, aunque ya no esté activa. */}
                          {!cuentas.some((c: any) => c.id === p.cuenta_id) && <option value={p.cuenta_id}>{p.cuenta}</option>}
                          {cuentas.filter((c: any) => c.moneda === p.moneda)
                            .map((c: any) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                        </select>
                        <Boton tipo="submit" variante="suave" className="py-1 px-2.5 text-[12px]">Cambiar</Boton>
                      </form>
                    )}
                  </TD>
                  <TD alinear="right">{plata(p.monto, p.moneda)}</TD>
                  <TD alinear="right">
                    <form action={quitarPago} className="inline-flex items-center gap-2">
                      <input type="hidden" name="pago" value={p.id} />
                      <label className="flex items-center gap-1.5 text-[12px] text-[var(--c-tinta-media)]">
                        <input type="checkbox" required /> Seguro
                      </label>
                      <Boton tipo="submit" variante="peligro" className="py-1 px-2.5 text-[12px]">Quitar</Boton>
                    </form>
                  </TD>
                </tr>
              ))}
            </tbody>
          </Tabla>
        </Panel>

        <Panel className="border-[var(--c-rojo-borde)]">
          <PanelTitulo titulo="Borrar la venta"
            detalle="Para una venta cargada por error, por ejemplo repetida. Se borran también sus cobros en la caja y su saldo a cobrar, y la unidad vuelve a como estaba antes." />
          {v.permuta_vehiculo_id && (
            <p className="mb-3 text-[12.5px] text-[var(--c-amarillo-alto,var(--c-tinta-clara))]">
              El usado que entró en permuta queda en el stock. Si en realidad no entró, dalo de baja desde su ficha.
            </p>
          )}
          <form action={borrar} className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-[13px] text-[var(--c-tinta-media)]">
              <input type="checkbox" required /> Sí, borrar la venta N° {nro}
            </label>
            <Boton tipo="submit" variante="peligro"><Trash2 size={15} /> Borrar la venta</Boton>
          </form>
        </Panel>
      </div>
    </>
  );
}
