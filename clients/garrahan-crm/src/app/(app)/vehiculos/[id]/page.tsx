import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { Plus, Receipt, HandCoins, Wrench, FileText, Pencil, Globe, Trash2, Star, ChevronLeft, ChevronRight } from "lucide-react";
import { avisoOk, avisoError, SIN_PERMISO } from "@/lib/aviso";
import { sql } from "@/lib/db";
import { requierePermiso, veCostos, puede } from "@/lib/auth";
import { registrarCosto } from "@/lib/costos";
import { ventaActiva } from "@/lib/ventas";
import { plata, numero, km as fkm, dominio, porcentaje, fecha } from "@/lib/format";
import { ESTADOS_VEHICULO, ALERTAS, TIPO_ADQUISICION, TIPOS_COSTO } from "@/lib/constantes";
import {
  Encabezado, KPI, GrillaKPI, Panel, PanelTitulo, Chip, Tabla, TH, TD,
  FilaVacia, Boton, Dato, Campo,
} from "@/components/ui";
import SubirFotos from "@/components/subir-fotos";

export const dynamic = "force-dynamic";

const TABS = [
  { v: "general", l: "General" },
  { v: "fotos", l: "Fotos" },
  { v: "costos", l: "Costos" },
  { v: "ficha", l: "Ficha técnica" },
  { v: "movimientos", l: "Movimientos" },
  { v: "documentos", l: "Documentación" },
];

export default async function Vehiculo({ params, searchParams }: { params: Promise<any>; searchParams: Promise<any> }) {
  const u = await requierePermiso("vehiculos");
  const verCostos = veCostos(u);
  const { id } = await params;
  const { tab = "general" } = await searchParams;

  const [v] = await sql`SELECT * FROM v_vehiculos WHERE id = ${id}`;
  if (!v) notFound();

  const editar = puede(u, "vehiculos.editar");

  const esDueno = u.rol === "dueno";
  // La venta del auto, para llegar directo a cobrarle al cliente lo que trae.
  const venta = await ventaActiva(Number(id));

  const [costos, movimientos, ficha, documentos, proveedores, ordenes, fotos, cuentas] = await Promise.all([
    sql`SELECT c.*, p.nombre AS proveedor,
               (SELECT cu.nombre FROM caja_movimientos m JOIN caja_cuentas cu ON cu.id = m.cuenta_id
                WHERE m.costo_id = c.id LIMIT 1) AS pagado_desde
        FROM vehiculo_costos c
        LEFT JOIN proveedores p ON p.id = c.proveedor_id
        WHERE c.vehiculo_id = ${id} ORDER BY c.fecha DESC, c.id DESC`,
    sql`SELECT m.*, cu.nombre AS cuenta FROM caja_movimientos m
        LEFT JOIN caja_cuentas cu ON cu.id = m.cuenta_id
        WHERE m.vehiculo_id = ${id} ORDER BY m.fecha DESC LIMIT 50`,
    sql`SELECT * FROM vehiculo_ficha WHERE vehiculo_id = ${id}`,
    sql`SELECT * FROM vehiculo_documentos WHERE vehiculo_id = ${id} ORDER BY subido_en DESC`,
    sql`SELECT id, nombre FROM proveedores WHERE activo ORDER BY nombre`,
    sql`SELECT o.*, (SELECT count(*) FROM orden_items i WHERE i.orden_id = o.id)::int AS total,
               (SELECT count(*) FROM orden_items i WHERE i.orden_id = o.id AND i.hecho)::int AS hechos
        FROM ordenes_taller o WHERE o.vehiculo_id = ${id} ORDER BY o.id DESC`,
    sql`SELECT id FROM vehiculo_fotos WHERE vehiculo_id = ${id} ORDER BY posicion, id`,
    // El costo de la unidad va en pesos: solo se paga desde cuentas en pesos.
    sql`SELECT id, nombre FROM caja_cuentas WHERE activa AND moneda = 'ARS' ORDER BY principal DESC, posicion, id`,
  ]);
  const enLaWeb = v.publicado && v.estado === "disponible";

  const f = ficha[0] || {};
  const e = ESTADOS_VEHICULO[v.estado] || { label: v.estado, tono: "gris" as const };
  const a = v.alerta ? ALERTAS[v.alerta] : null;

  /* ---------------------------------------------------------- acciones */
  async function agregarCosto(fd: FormData) {
    "use server";
    const usr = await requierePermiso("vehiculos");
    if (!veCostos(usr)) return avisoError(SIN_PERMISO);
    const monto = Number(fd.get("monto") || 0);
    if (!monto) return avisoError("Falta el monto.");
    const pago = String(fd.get("cuenta") || "");
    if (!pago) return avisoError("Elegí de qué cuenta salió la plata, o «No registrar en Caja».");
    const cuenta = pago === "no" ? 0 : Number(pago);
    const tipo = String(fd.get("tipo") || "Otro");
    const detalle = String(fd.get("detalle") || "").trim();
    const proveedor = fd.get("proveedor") ? Number(fd.get("proveedor")) : null;
    const [prov] = proveedor ? await sql`SELECT nombre FROM proveedores WHERE id = ${proveedor}` : [];
    const [auto] = await sql`SELECT marca, modelo FROM vehiculos WHERE id = ${id}`;
    await sql.begin(async (tx) => {
      await registrarCosto(tx, {
        vehiculo: Number(id), tipo, detalle, proveedor, monto,
        fecha: String(fd.get("fecha") || new Date().toISOString().slice(0, 10)),
      }, cuenta ? {
        cuenta, monto, moneda: "ARS", cotizacion: 1, forma_pago: "",
        descripcion: `${detalle || tipo} · ${auto.marca} ${auto.modelo}`, contraparte: prov?.nombre || "",
      } : null, usr.id);
      await tx`INSERT INTO auditoria (usuario_id, entidad, entidad_id, accion, detalle)
               VALUES (${usr.id}, 'vehiculo', ${id}, 'costo_agregado',
                       ${"$" + monto + (cuenta ? " · registrado en Caja" : "")})`;
    });
    revalidatePath(`/vehiculos/${id}`);
    revalidatePath("/caja");
    await avisoOk(cuenta ? "Costo agregado y registrado en Caja" : "Costo agregado");
  }

  /** Quita un costo cargado a mano y, si se había pagado desde Caja, también ese egreso. */
  async function quitarCosto(fd: FormData) {
    "use server";
    const usr = await requierePermiso("vehiculos");
    if (usr.rol !== "dueno") return avisoError(SIN_PERMISO);
    const costo = Number(fd.get("costo") || 0);
    const [c] = await sql`SELECT * FROM vehiculo_costos WHERE id = ${costo} AND vehiculo_id = ${id}`;
    if (!c) return avisoError("Ese costo ya no está.");
    if (c.origen !== "manual") return avisoError("Ese costo sale de una orden de taller: se corrige desde la orden.");
    await sql.begin(async (tx) => {
      const caja = await tx`DELETE FROM caja_movimientos WHERE costo_id = ${costo} RETURNING id`;
      await tx`DELETE FROM vehiculo_costos WHERE id = ${costo}`;
      await tx`INSERT INTO auditoria (usuario_id, entidad, entidad_id, accion, detalle)
               VALUES (${usr.id}, 'vehiculo', ${id}, 'costo_quitado',
                       ${`${c.tipo} · ${c.detalle || "—"} · $${Number(c.monto)}` + (caja.length ? " · también se borró de Caja" : "")})`;
    });
    revalidatePath(`/vehiculos/${id}`);
    revalidatePath("/caja");
    await avisoOk("Costo quitado");
  }

  async function cambiarEstado(fd: FormData) {
    "use server";
    const usr = await requierePermiso("vehiculos");
    const nuevo = String(fd.get("estado") || "");
    if (!ESTADOS_VEHICULO[nuevo]) return avisoError("Ese estado no existe.");
    await sql`UPDATE vehiculos SET estado = ${nuevo} WHERE id = ${id}`;
    await sql`INSERT INTO auditoria (usuario_id, entidad, entidad_id, accion, detalle)
              VALUES (${usr.id}, 'vehiculo', ${id}, 'estado', ${nuevo})`;
    revalidatePath(`/vehiculos/${id}`);
    await avisoOk(`Unidad: ${ESTADOS_VEHICULO[nuevo].label}`);
  }

  /* ------------------------------------------------------------- fotos */
  async function fotoAccion(fd: FormData) {
    "use server";
    const usr = await requierePermiso("vehiculos");
    if (!puede(usr, "vehiculos.editar")) return avisoError(SIN_PERMISO);
    const foto = Number(fd.get("foto"));
    const que = String(fd.get("que"));
    const lista = (await sql`SELECT id FROM vehiculo_fotos WHERE vehiculo_id = ${id}
                             ORDER BY posicion, id`).map((r: any) => Number(r.id));
    const i = lista.indexOf(foto);
    if (i < 0) return avisoError("Esa foto ya no está.");

    if (que === "borrar") {
      await sql`DELETE FROM vehiculo_fotos WHERE id = ${foto} AND vehiculo_id = ${id}`;
      lista.splice(i, 1);
    } else if (que === "portada") {
      lista.splice(i, 1);
      lista.unshift(foto);
    } else if (que === "izq" && i > 0) {
      [lista[i - 1], lista[i]] = [lista[i], lista[i - 1]];
    } else if (que === "der" && i < lista.length - 1) {
      [lista[i + 1], lista[i]] = [lista[i], lista[i + 1]];
    }
    // Se renumera todo: así la posición nunca queda con huecos ni repetidos.
    for (let k = 0; k < lista.length; k++) {
      await sql`UPDATE vehiculo_fotos SET posicion = ${k} WHERE id = ${lista[k]}`;
    }
    revalidatePath(`/vehiculos/${id}`);
    await avisoOk(que === "borrar" ? "Foto borrada" : que === "portada" ? "Foto de portada cambiada" : "Orden de fotos guardado");
  }

  /* -------------------------------------------------------------- ficha */
  async function guardarFicha(fd: FormData) {
    "use server";
    const usr = await requierePermiso("vehiculos");
    if (!puede(usr, "vehiculos.editar")) return avisoError(SIN_PERMISO);
    const si = (k: string) => fd.get(k) === "on";
    const n = (k: string) => Number(fd.get(k) || 0);
    const vence = String(fd.get("vtv_vence") || "") || null;
    await sql`
      INSERT INTO vehiculo_ficha (vehiculo_id, vtv, vtv_vence, titulo, cedula, form_08, informe_dominio,
                                  deuda_patentes, infracciones, prenda, notas)
      VALUES (${id}, ${si("vtv")}, ${vence}, ${si("titulo")}, ${si("cedula")}, ${si("form_08")},
              ${si("informe_dominio")}, ${n("deuda_patentes")}, ${n("infracciones")}, ${si("prenda")},
              ${String(fd.get("notas") || "") || null})
      ON CONFLICT (vehiculo_id) DO UPDATE SET
        vtv = EXCLUDED.vtv, vtv_vence = EXCLUDED.vtv_vence, titulo = EXCLUDED.titulo,
        cedula = EXCLUDED.cedula, form_08 = EXCLUDED.form_08, informe_dominio = EXCLUDED.informe_dominio,
        deuda_patentes = EXCLUDED.deuda_patentes, infracciones = EXCLUDED.infracciones,
        prenda = EXCLUDED.prenda, notas = EXCLUDED.notas`;
    await sql`INSERT INTO auditoria (usuario_id, entidad, entidad_id, accion, detalle)
              VALUES (${usr.id}, 'vehiculo', ${id}, 'ficha', null)`;
    revalidatePath(`/vehiculos/${id}`);
    await avisoOk("Ficha guardada");
  }

  const tabUrl = (t: string) => `/vehiculos/${id}?tab=${t}`;

  return (
    <>
      <Encabezado
        volver="/vehiculos"
        titulo={<>{v.marca} {v.modelo} {v.version && <span className="text-[var(--c-tinta-media)] font-normal">{v.version}</span>} {v.anio}</>}
        detalle={`${dominio(v.dominio) === "—" ? "Sin dominio (0km)" : dominio(v.dominio)} · ${v.sucursal || "Sin sucursal"}`}
        acciones={
          <>
            <Chip tono={e.tono}>{e.label}</Chip>
            <span title={enLaWeb ? "Se ve en garrahanautomotores.com.ar"
                        : v.publicado ? "Sale en la web cuando esté disponible" : "No está publicada"}>
              <Chip tono={enLaWeb ? "verde" : "gris"}>
                <Globe size={11} className="inline -mt-px mr-1" />{enLaWeb ? "En la web" : "Fuera de la web"}
              </Chip>
            </span>
            {editar && (
              <Boton href={`/vehiculos/${id}/editar`} variante="suave"><Pencil size={14} /> Editar</Boton>
            )}
            <form action={cambiarEstado} className="flex gap-2">
              <select name="estado" defaultValue={v.estado} className="campo w-auto py-1.5 text-[12.5px]">
                {Object.entries(ESTADOS_VEHICULO).map(([k, x]) => (
                  <option key={k} value={k}>{x.label}</option>
                ))}
              </select>
              <Boton tipo="submit" variante="suave">Cambiar</Boton>
            </form>
            {v.tipo_adquisicion === "consignacion" && (
              <a href={`/documentos/mandato/${id}`} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2
                  text-[13px] font-semibold bg-[var(--c-activo)] hover:bg-[var(--c-activo-alto)] text-[var(--c-tinta-clara)]
                  border border-[var(--c-borde)] transition-colors">
                <FileText size={15} /> Mandato
              </a>
            )}
            {/* El papel de cuando la agencia le compra el auto al titular. Lleva el
                precio de compra, así que lo ve quien ve costos. */}
            {v.tipo_adquisicion === "compra_directa" && verCostos && (
              <a href={`/documentos/boleto-compra/${id}`} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2
                  text-[13px] font-semibold bg-[var(--c-activo)] hover:bg-[var(--c-activo-alto)] text-[var(--c-tinta-clara)]
                  border border-[var(--c-borde)] transition-colors">
                <FileText size={15} /> Boleto de compra
              </a>
            )}
            {venta ? (
              <Boton href={`/ventas/${venta.id}#cobrar`}><HandCoins size={15} /> Cobrar / ver la venta</Boton>
            ) : !["vendido", "baja"].includes(v.estado) && (
              <Boton href={`/ventas/nueva?vehiculo=${id}`}><Receipt size={15} /> Crear venta</Boton>
            )}
          </>
        }
      />

      {/* ------------------------------------------------------------- KPIs */}
      {verCostos ? (
        <GrillaKPI>
          <KPI label="Costo total invertido" valor={plata(v.costo_total)}
               detalle={`compra ${plata(v.valor_compra)}`} />
          <KPI label="Precio de venta" valor={Number(v.precio_venta) > 0 ? plata(v.precio_venta) : "Sin definir"} />
          <KPI label="Ganancia bruta"
               valor={<span className={Number(v.margen) >= 0 ? "text-[var(--c-verde)]" : "text-[var(--c-rojo-alto)]"}>{plata(v.margen)}</span>} />
          <KPI label="Margen" valor={porcentaje(v.margen_pct)}
               detalle={a ? `${v.dias_stock} días en playón` : undefined} tono={a?.tono} />
        </GrillaKPI>
      ) : (
        <GrillaKPI cols={3}>
          <KPI label="Precio de venta" valor={Number(v.precio_venta) > 0 ? plata(v.precio_venta) : "Sin definir"} />
          <KPI label="Precio mínimo" valor={v.precio_minimo ? plata(v.precio_minimo) : "—"}
               detalle="autorizado para negociar" />
          <KPI label="Días en playón" valor={numero(v.dias_stock)} tono={a?.tono} detalle={a?.label} />
        </GrillaKPI>
      )}

      {/* ------------------------------------------------------------- tabs */}
      <div className="flex flex-wrap gap-1 mt-6 mb-4 border-b border-[var(--c-borde)]">
        {TABS.map((t) => {
          const n = t.v === "costos" ? costos.length
                  : t.v === "movimientos" ? movimientos.length
                  : t.v === "documentos" ? documentos.length
                  : t.v === "fotos" ? fotos.length : null;
          if (t.v === "costos" && !verCostos) return null;
          if (t.v === "movimientos" && !verCostos) return null;
          return (
            <Link key={t.v} href={tabUrl(t.v)}
              className={`px-3.5 py-2.5 text-[13px] font-medium border-b-2 -mb-px transition-colors
                ${tab === t.v ? "border-[var(--c-primario)] text-[var(--c-tinta)]" : "border-transparent text-[var(--c-tinta-media)] hover:text-[var(--c-tinta-clara)]"}`}>
              {t.l}{n !== null && <span className="ml-1.5 text-[11px] text-[var(--c-tinta-tenue)] tabular">({n})</span>}
            </Link>
          );
        })}
      </div>

      {/* ---------------------------------------------------------- general */}
      {tab === "general" && (
        <div className="grid lg:grid-cols-2 gap-4">
          <div className="space-y-4">
          {fotos.length > 0 ? (
            <Link href={tabUrl("fotos")} className="block">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/fotos/${fotos[0].id}`} alt={`${v.marca} ${v.modelo}`}
                className="w-full aspect-[4/3] object-cover rounded-xl border border-[var(--c-borde)]" />
            </Link>
          ) : editar && (
            <Link href={tabUrl("fotos")}
              className="flex items-center justify-center aspect-[4/3] rounded-xl border-2 border-dashed
                border-[var(--c-borde)] text-[13px] text-[var(--c-tinta-tenue)] hover:border-[var(--c-primario)]">
              Sin fotos todavía · tocá para cargar
            </Link>
          )}
          <Panel>
            <PanelTitulo titulo="Datos del vehículo" />
            <Dato label="Dominio">{dominio(v.dominio)}</Dato>
            <Dato label="Marca">{v.marca}</Dato>
            <Dato label="Modelo">{v.modelo}</Dato>
            <Dato label="Versión">{v.version || "—"}</Dato>
            <Dato label="Año">{v.anio || "—"}</Dato>
            <Dato label="Kilometraje">{fkm(v.km)}</Dato>
            <Dato label="Condición">{v.condicion === "0km" ? "0 km" : "Usado"}</Dato>
            <Dato label="Color">{v.color || "—"}</Dato>
            <Dato label="Combustible">{v.combustible || "—"}</Dato>
            <Dato label="Transmisión">{v.transmision || "—"}</Dato>
            <Dato label="N° de motor">{v.nro_motor || "—"}</Dato>
            <Dato label="N° de chasis">{v.nro_chasis || "—"}</Dato>
          </Panel>
          </div>

          <div className="space-y-4">
            <Panel>
              <PanelTitulo titulo="Origen e ingreso" />
              <Dato label="Tipo de adquisición">{TIPO_ADQUISICION[v.tipo_adquisicion] || "—"}</Dato>
              <Dato label="Titular">{v.titular || "—"}</Dato>
              <Dato label="DNI / CUIT titular">{v.dni_titular || "—"}</Dato>
              {(v.titular_direccion || v.titular_localidad) && (
                <Dato label="Domicilio titular">{[v.titular_direccion, v.titular_localidad].filter(Boolean).join(", ")}</Dato>
              )}
              {v.titular_telefono && <Dato label="Teléfono titular">{v.titular_telefono}</Dato>}
              <Dato label="Fecha de ingreso">{fecha(v.fecha_ingreso)}</Dato>
              <Dato label="Días en playón">
                {a ? <Chip tono={a.tono}>{v.dias_stock} días · {a.label}</Chip> : `${v.dias_stock} días`}
              </Dato>
              <Dato label="Ubicación">{v.sucursal || "—"}</Dato>
              {verCostos && <Dato label="Inversor">{v.inversor || "Capital propio"}</Dato>}
              {verCostos && <Dato label="Valor de compra">{plata(v.valor_compra)}</Dato>}
            </Panel>

            {ordenes.length > 0 && (
              <Panel>
                <PanelTitulo titulo="Paso por taller"
                  accion={<Link href="/taller" className="text-[12.5px] text-[var(--c-primario)] hover:underline">Ver taller</Link>} />
                {ordenes.map((o: any) => (
                  <div key={o.id} className="flex items-center justify-between py-2 border-b border-[var(--c-borde-suave)] last:border-0">
                    <div>
                      <div className="text-[13px]">Orden #{o.id}</div>
                      <div className="text-[11.5px] text-[var(--c-tinta-tenue)]">{fecha(o.fecha_ingreso)}</div>
                    </div>
                    <div className="text-[12.5px] text-[var(--c-tinta-media)] tabular">{o.hechos}/{o.total} tareas</div>
                  </div>
                ))}
              </Panel>
            )}

            {v.observaciones && (
              <Panel>
                <PanelTitulo titulo="Observaciones" />
                <p className="text-[13px] text-[var(--c-tinta-clara)] leading-relaxed whitespace-pre-line">{v.observaciones}</p>
              </Panel>
            )}
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------ fotos */}
      {tab === "fotos" && (
        <Panel>
          <PanelTitulo titulo="Fotos"
            detalle="La primera es la portada en la web. Se pueden subir varias juntas, desde el celular también."
            accion={editar ? <SubirFotos vehiculoId={Number(id)} /> : undefined} />
          {fotos.length === 0 ? (
            <p className="text-[13px] text-[var(--c-tinta-tenue)] py-10 text-center">
              Esta unidad todavía no tiene fotos.
            </p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {fotos.map((f: any, i: number) => (
                <div key={f.id} className="relative rounded-lg overflow-hidden border border-[var(--c-borde)]">
                  <a href={`/api/fotos/${f.id}`} target="_blank" rel="noreferrer">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/api/fotos/${f.id}`} alt="" loading="lazy" className="w-full aspect-[4/3] object-cover" />
                  </a>
                  {i === 0 && (
                    <span className="absolute top-2 left-2"><Chip tono="verde">Portada</Chip></span>
                  )}
                  {editar && (
                    <div className="flex justify-between gap-1 p-1.5 bg-[var(--c-panel)]">
                      <div className="flex gap-1">
                        <BotonFoto accion={fotoAccion} foto={f.id} que="izq" titulo="Mover a la izquierda"><ChevronLeft size={14} /></BotonFoto>
                        <BotonFoto accion={fotoAccion} foto={f.id} que="der" titulo="Mover a la derecha"><ChevronRight size={14} /></BotonFoto>
                        {i > 0 && <BotonFoto accion={fotoAccion} foto={f.id} que="portada" titulo="Usar de portada"><Star size={14} /></BotonFoto>}
                      </div>
                      <BotonFoto accion={fotoAccion} foto={f.id} que="borrar" titulo="Borrar la foto"><Trash2 size={14} /></BotonFoto>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}

      {/* ----------------------------------------------------------- costos */}
      {tab === "costos" && verCostos && (
        <div className="space-y-4">
          <Panel>
            <PanelTitulo titulo="Agregar un costo"
              detalle="Se suma al costo de esta unidad y recalcula el margen en el momento." />
            <form action={agregarCosto} className="grid sm:grid-cols-3 lg:grid-cols-6 gap-3 items-end">
              <Campo label="Tipo">
                <select name="tipo" className="campo">
                  {TIPOS_COSTO.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </Campo>
              <Campo label="Detalle" ancho="sm:col-span-2">
                <input name="detalle" className="campo" placeholder="Qué se hizo" />
              </Campo>
              <Campo label="Proveedor">
                <select name="proveedor" className="campo">
                  <option value="">—</option>
                  {proveedores.map((p: any) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
                </select>
              </Campo>
              <Campo label="Monto">
                <input name="monto" type="number" step="0.01" required className="campo" placeholder="0" />
              </Campo>
              <Campo label="Se pagó desde" ancho="sm:col-span-2 lg:col-span-2">
                <select name="cuenta" required className="campo" defaultValue="">
                  <option value="" disabled>Elegí…</option>
                  {cuentas.map((c: any) => <option key={c.id} value={c.id}>{c.nombre} (sale de Caja)</option>)}
                  <option value="no">No registrar en Caja (no se pagó o ya está cargado)</option>
                </select>
              </Campo>
              <input type="hidden" name="fecha" value={new Date().toISOString().slice(0, 10)} />
              <div className="sm:col-span-3 lg:col-span-6">
                <Boton tipo="submit"><Plus size={15} /> Agregar costo</Boton>
              </div>
            </form>
          </Panel>

          <Tabla>
            <thead>
              <tr>
                <TH>Tipo</TH><TH>Detalle</TH><TH>Origen</TH><TH>Fecha</TH>
                <TH>Proveedor</TH><TH alinear="right">Monto</TH><TH alinear="right">Acumulado</TH>
                {esDueno && <TH><span className="sr-only">Quitar</span></TH>}
              </tr>
            </thead>
            <tbody>
              {costos.length === 0 && <FilaVacia cols={esDueno ? 8 : 7} mensaje="Esta unidad todavía no tiene costos cargados." />}
              {(() => { let acc = 0; return costos.map((c: any) => {
                acc += Number(c.monto);
                return (
                  <tr key={c.id} className="hover:bg-[var(--c-hover)]">
                    <TD className="font-medium">{c.tipo}</TD>
                    <TD className="text-[var(--c-tinta-media)]">
                      {c.detalle || "—"}
                      {c.pagado_desde && <div className="text-[11.5px] text-[var(--c-tinta-tenue)]">Pagado desde {c.pagado_desde}</div>}
                    </TD>
                    <TD><Chip tono={c.origen === "taller" ? "naranja" : "gris"}>
                      {c.origen === "taller" ? "Taller" : "Manual"}</Chip></TD>
                    <TD className="text-[var(--c-tinta-media)]">{fecha(c.fecha)}</TD>
                    <TD className="text-[var(--c-tinta-media)]">{c.proveedor || "—"}</TD>
                    <TD alinear="right">{plata(c.monto)}</TD>
                    <TD alinear="right" className="text-[var(--c-tinta-tenue)]">{plata(acc)}</TD>
                    {esDueno && (
                      <TD alinear="right">
                        {c.origen === "manual" && (
                          <form action={quitarCosto}>
                            <input type="hidden" name="costo" value={c.id} />
                            <button type="submit" aria-label="Quitar el costo"
                              title={c.pagado_desde ? "Quita el costo y su egreso en Caja" : "Quitar el costo"}
                              className="inline-grid place-items-center h-7 w-7 rounded-lg text-[var(--c-tinta-tenue)]
                                hover:text-[var(--c-rojo-alto)] hover:bg-[var(--c-activo)]">
                              <Trash2 size={14} />
                            </button>
                          </form>
                        )}
                      </TD>
                    )}
                  </tr>
                );
              }); })()}
            </tbody>
          </Tabla>

          <Panel>
            <PanelTitulo titulo="Resumen de costos" />
            <Dato label="Valor de compra">{plata(v.valor_compra)}</Dato>
            <Dato label="Costos adicionales (taller, detailing, extras)">{plata(v.costos)}</Dato>
            <div className="flex items-baseline justify-between gap-6 pt-3 mt-1 border-t border-[var(--c-borde)]">
              <span className="text-[13px] font-semibold">Total invertido</span>
              <span className="text-[16px] font-semibold tabular text-[var(--c-enlace)]">{plata(v.costo_total)}</span>
            </div>
          </Panel>
        </div>
      )}

      {/* ------------------------------------------------------------ ficha */}
      {tab === "ficha" && (
        <Panel>
          <PanelTitulo titulo="Documentación y estado legal"
            detalle="Lo que hay que tener en orden antes de entregar la unidad." />
          <div className="grid sm:grid-cols-2 gap-x-8">
            <div>
              <Dato label="Título">{f.titulo ? <Chip tono="verde">Sí</Chip> : <Chip tono="rojo">Falta</Chip>}</Dato>
              <Dato label="Cédula verde">{f.cedula ? <Chip tono="verde">Sí</Chip> : <Chip tono="rojo">Falta</Chip>}</Dato>
              <Dato label="Formulario 08">{f.form_08 ? <Chip tono="verde">Firmado</Chip> : <Chip tono="amarillo">Pendiente</Chip>}</Dato>
              <Dato label="Informe de dominio">{f.informe_dominio ? <Chip tono="verde">Sí</Chip> : <Chip tono="gris">—</Chip>}</Dato>
            </div>
            <div>
              <Dato label="VTV">{f.vtv ? <Chip tono="verde">Vigente{f.vtv_vence ? ` hasta ${fecha(f.vtv_vence)}` : ""}</Chip> : <Chip tono="gris">—</Chip>}</Dato>
              <Dato label="Prenda">{f.prenda ? <Chip tono="rojo">Con prenda</Chip> : <Chip tono="verde">Libre</Chip>}</Dato>
              <Dato label="Deuda de patentes">{Number(f.deuda_patentes) > 0 ? <span className="text-[var(--c-rojo-alto)]">{plata(f.deuda_patentes)}</span> : "Sin deuda"}</Dato>
              <Dato label="Infracciones">{Number(f.infracciones) > 0 ? <span className="text-[var(--c-rojo-alto)]">{plata(f.infracciones)}</span> : "Sin infracciones"}</Dato>
            </div>
          </div>
          {f.notas && <p className="mt-4 text-[13px] text-[var(--c-tinta-media)]">{f.notas}</p>}

          {editar && (
            <details className="mt-5 pt-4 border-t border-[var(--c-borde)]">
              <summary className="cursor-pointer text-[13px] font-semibold text-[var(--c-enlace)]">Actualizar la ficha</summary>
              <form action={guardarFicha} className="mt-4 space-y-4">
                <div className="flex flex-wrap gap-x-6 gap-y-2 text-[13px]">
                  {[["titulo", "Título"], ["cedula", "Cédula verde"], ["form_08", "08 firmado"],
                    ["informe_dominio", "Informe de dominio"], ["vtv", "VTV vigente"], ["prenda", "Tiene prenda"]]
                    .map(([k, l]) => (
                      <label key={k} className="inline-flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" name={k} defaultChecked={!!f[k]} className="h-4 w-4 accent-[var(--c-primario)]" />{l}
                      </label>
                    ))}
                </div>
                <div className="grid sm:grid-cols-3 gap-4">
                  <Campo label="VTV vence">
                    <input name="vtv_vence" type="date" className="campo"
                      defaultValue={f.vtv_vence ? new Date(f.vtv_vence).toISOString().slice(0, 10) : ""} />
                  </Campo>
                  <Campo label="Deuda de patentes">
                    <input name="deuda_patentes" type="number" step="0.01" min="0" className="campo" defaultValue={f.deuda_patentes ?? 0} />
                  </Campo>
                  <Campo label="Infracciones">
                    <input name="infracciones" type="number" step="0.01" min="0" className="campo" defaultValue={f.infracciones ?? 0} />
                  </Campo>
                  <Campo label="Notas" ancho="sm:col-span-3">
                    <input name="notas" className="campo" defaultValue={f.notas ?? ""} />
                  </Campo>
                </div>
                <Boton tipo="submit">Guardar la ficha</Boton>
              </form>
            </details>
          )}
        </Panel>
      )}

      {/* ------------------------------------------------------ movimientos */}
      {tab === "movimientos" && verCostos && (
        <Tabla>
          <thead>
            <tr><TH>Fecha</TH><TH>Descripción</TH><TH>Cuenta</TH><TH>Tipo</TH><TH alinear="right">Monto</TH></tr>
          </thead>
          <tbody>
            {movimientos.length === 0 && <FilaVacia cols={5} mensaje="No hay movimientos de caja asociados a esta unidad." />}
            {movimientos.map((m: any) => (
              <tr key={m.id} className="hover:bg-[var(--c-hover)]">
                <TD className="text-[var(--c-tinta-media)]">{fecha(m.fecha)}</TD>
                <TD>{m.descripcion}</TD>
                <TD className="text-[var(--c-tinta-media)]">{m.cuenta}</TD>
                <TD><Chip tono={m.tipo === "ingreso" ? "verde" : "rojo"}>{m.tipo === "ingreso" ? "Ingreso" : "Egreso"}</Chip></TD>
                <TD alinear="right">{plata(m.equivalente_ars)}</TD>
              </tr>
            ))}
          </tbody>
        </Tabla>
      )}

      {/* ------------------------------------------------------- documentos */}
      {tab === "documentos" && (
        <Panel>
          <PanelTitulo titulo="Documentación" detalle="Título, 08, informe de dominio, fotos." />
          {documentos.length === 0 ? (
            <p className="text-[13px] text-[var(--c-tinta-tenue)] py-8 text-center">
              Todavía no hay archivos cargados para esta unidad.
            </p>
          ) : (
            <div className="space-y-2">
              {documentos.map((d: any) => (
                <a key={d.id} href={d.archivo} target="_blank" rel="noreferrer"
                  className="flex items-center justify-between rounded-lg border border-[var(--c-borde)]
                    bg-[var(--c-hueco)] px-3.5 py-2.5 hover:border-[var(--c-primario)]">
                  <span className="text-[13px]">{d.nombre}</span>
                  <span className="text-[11.5px] text-[var(--c-tinta-tenue)]">{fecha(d.subido_en)}</span>
                </a>
              ))}
            </div>
          )}
        </Panel>
      )}
    </>
  );
}

function BotonFoto({ accion, foto, que, titulo, children }: {
  accion: (fd: FormData) => Promise<void>; foto: number; que: string; titulo: string; children: React.ReactNode;
}) {
  return (
    <form action={accion}>
      <input type="hidden" name="foto" value={foto} />
      <input type="hidden" name="que" value={que} />
      <button type="submit" title={titulo} aria-label={titulo}
        className={`h-7 w-7 grid place-items-center rounded-md text-[var(--c-tinta-media)] hover:bg-[var(--c-activo)]
          ${que === "borrar" ? "hover:text-[var(--c-rojo-alto)]" : "hover:text-[var(--c-tinta)]"}`}>
        {children}
      </button>
    </form>
  );
}
