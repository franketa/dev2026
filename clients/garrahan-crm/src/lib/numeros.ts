import { sql } from "./db";
import {
  CATEGORIAS, CATEGORIAS_INVENTARIO, CATEGORIA_RETIRO, CATEGORIAS_COBRO_VENTA,
  CATEGORIA_APORTE_INVERSOR, CATEGORIA_PAGO_INVERSOR,
} from "./constantes";

/**
 * Los números del mes, en un solo lugar. Contesta dos preguntas y nada más:
 *
 *   ¿Cuánto ganamos?           Lo que dejaron los autos vendidos (venta menos
 *                              costo) más otros ingresos, menos los gastos.
 *   ¿Qué pasó con la plata?    Lo que entró y lo que salió de la caja.
 *
 * Son distintas a propósito: comprar un auto, pagarle a un inversor o que los
 * dueños retiren plata baja la caja pero no es perder. Por eso la caja puede
 * dar negativa en un mes que dio ganancia, y acá se ve por qué.
 *
 * Toda pantalla que muestre la ganancia del mes la saca de acá, para que no
 * haya dos cuentas distintas del mismo número.
 */

/** Qué es cada movimiento de caja para la ganancia y para la plata. */
type Clase = "cobro_venta" | "aporte_inversor" | "otro_ingreso" | "gasto" | "autos" | "pago_inversor" | "retiro";

export function claseDeMovimiento(tipo: string, categoria: string | null): Clase {
  const c = categoria || "";
  if (tipo === "ingreso") {
    if (CATEGORIAS_COBRO_VENTA.includes(c)) return "cobro_venta";
    if (c === CATEGORIA_APORTE_INVERSOR) return "aporte_inversor";
    return "otro_ingreso";
  }
  if (CATEGORIAS_INVENTARIO.includes(c)) return "autos";
  if (c === CATEGORIA_PAGO_INVERSOR) return "pago_inversor";
  if (c === CATEGORIA_RETIRO) return "retiro";
  return "gasto";
}

const etiqueta = (c: string | null) => CATEGORIAS.find((x) => x.valor === c)?.label || c || "Sin categoría";

/** Primer día del mes y del mes siguiente, como texto: sin husos en el medio. */
function rango(mes: number, anio: number) {
  const iso = (a: number, m: number) => `${a}-${String(m).padStart(2, "0")}-01`;
  return { desde: iso(anio, mes), hasta: mes === 12 ? iso(anio + 1, 1) : iso(anio, mes + 1) };
}

// Lo que deja una venta, y la parte de eso que es del inversor del auto.
// Son funciones para que cada consulta arme su propio fragmento.
const margen = () => sql`(v.precio - v.descuento - x.costo_total)`;
const parteInversor = () => sql`CASE WHEN x.propiedad <> 'consignacion'
  THEN (v.precio - v.descuento - x.costo_total) * COALESCE(i.participacion, 0) / 100 ELSE 0 END`;

export async function numerosDelMes(mes: number, anio: number, sucursal: number | null) {
  const { desde, hasta } = rango(mes, anio);
  const porSuc = sucursal ? sql`AND v.sucursal_id = ${sucursal}` : sql``;

  const [[vm], caja, saldos, vendedores, inversores, pagosInversores] = await Promise.all([
    // Una unidad propia deja margen. Una en consignación deja comisión, porque
    // el auto nunca fue de la agencia. De una de inversor, su parte no es nuestra.
    sql`SELECT count(*)::int AS unidades,
               count(*) FILTER (WHERE x.propiedad = 'propia')::int       AS u_propias,
               count(*) FILTER (WHERE x.propiedad = 'inversor')::int     AS u_inversor,
               count(*) FILTER (WHERE x.propiedad = 'consignacion')::int AS u_consig,
               COALESCE(SUM(v.precio - v.descuento), 0)                              AS facturado,
               COALESCE(SUM(${margen()}) FILTER (WHERE x.propiedad = 'propia'), 0)       AS propias,
               COALESCE(SUM(${margen()}) FILTER (WHERE x.propiedad = 'inversor'), 0)     AS de_inversores,
               COALESCE(SUM(${margen()}) FILTER (WHERE x.propiedad = 'consignacion'), 0) AS consignacion,
               COALESCE(SUM(${parteInversor()}), 0)                                   AS parte_inversores,
               COALESCE(SUM(v.comision), 0)                                          AS comisiones
        FROM ventas v
        JOIN v_vehiculos x ON x.id = v.vehiculo_id
        LEFT JOIN inversores i ON i.id = x.inversor_id
        WHERE v.estado = 'completada' AND v.fecha >= ${desde} AND v.fecha < ${hasta} ${porSuc}`,

    // La caja no es por sucursal: las cuentas son de toda la agencia.
    sql`SELECT tipo, categoria, COALESCE(SUM(equivalente_ars), 0) AS total
        FROM caja_movimientos
        WHERE tipo <> 'transferencia' AND fecha >= ${desde} AND fecha < ${hasta}
        GROUP BY tipo, categoria`,

    sql`SELECT s.moneda, COALESCE(SUM(s.saldo), 0) AS total
        FROM v_saldos s JOIN caja_cuentas c ON c.id = s.id WHERE c.activa GROUP BY s.moneda`,

    sql`SELECT COALESCE(us.nombre, 'Sin asignar') AS vendedor, count(*)::int AS unidades,
               COALESCE(SUM(v.precio - v.descuento), 0) AS facturado,
               COALESCE(SUM(${margen()}), 0) AS margen,
               COALESCE(SUM(v.comision), 0) AS comision
        FROM ventas v
        JOIN v_vehiculos x ON x.id = v.vehiculo_id
        LEFT JOIN usuarios us ON us.id = v.vendedor_id
        WHERE v.estado = 'completada' AND v.fecha >= ${desde} AND v.fecha < ${hasta} ${porSuc}
        GROUP BY us.nombre ORDER BY margen DESC`,

    // Por inversor: qué se vendió de cada uno, qué dejó y cuánto de eso es suyo.
    sql`SELECT i.id, i.nombre, i.participacion,
               count(v.id)::int AS unidades,
               COALESCE(SUM(${margen()}), 0) AS dejaron,
               COALESCE(SUM(${parteInversor()}), 0) AS su_parte,
               (SELECT count(*) FROM v_vehiculos w
                WHERE w.inversor_id = i.id AND w.estado NOT IN ('vendido','baja','promocion'))::int AS en_stock,
               (SELECT COALESCE(SUM(w.capital), 0) FROM v_vehiculos w
                WHERE w.inversor_id = i.id AND w.estado NOT IN ('vendido','baja','promocion')) AS capital_parado
        FROM inversores i
        LEFT JOIN v_vehiculos x ON x.inversor_id = i.id
        LEFT JOIN ventas v ON v.vehiculo_id = x.id AND v.estado = 'completada'
             AND v.fecha >= ${desde} AND v.fecha < ${hasta}
        WHERE i.activo AND i.tipo = 'externo'
        GROUP BY i.id, i.nombre, i.participacion ORDER BY i.nombre`,

    sql`SELECT inversor_id, COALESCE(SUM(equivalente_ars), 0) AS total
        FROM caja_movimientos
        WHERE tipo = 'egreso' AND categoria = ${CATEGORIA_PAGO_INVERSOR}
          AND fecha >= ${desde} AND fecha < ${hasta} AND inversor_id IS NOT NULL
        GROUP BY inversor_id`,
  ]);

  /* ------------------------------------------------------- la plata */
  const suma: Record<Clase, number> = {
    cobro_venta: 0, aporte_inversor: 0, otro_ingreso: 0, gasto: 0, autos: 0, pago_inversor: 0, retiro: 0,
  };
  const gastosPorCategoria: { categoria: string; label: string; total: number }[] = [];
  for (const m of caja as any[]) {
    const clase = claseDeMovimiento(m.tipo, m.categoria);
    suma[clase] += Number(m.total);
    if (clase === "gasto") gastosPorCategoria.push({ categoria: m.categoria || "", label: etiqueta(m.categoria), total: Number(m.total) });
  }
  gastosPorCategoria.sort((a, b) => b.total - a.total);
  const entro = suma.cobro_venta + suma.aporte_inversor + suma.otro_ingreso;
  const salio = suma.gasto + suma.autos + suma.pago_inversor + suma.retiro;

  /* ----------------------------------------------------- la ganancia */
  const propias = Number(vm.propias), deInversores = Number(vm.de_inversores);
  const consignacion = Number(vm.consignacion), parteInversores = Number(vm.parte_inversores);
  const autos = propias + deInversores + consignacion - parteInversores;
  const comisiones = Number(vm.comisiones);
  const ganancia = autos + suma.otro_ingreso - suma.gasto - comisiones;

  const pagado = new Map((pagosInversores as any[]).map((p) => [Number(p.inversor_id), Number(p.total)]));
  const saldo = (moneda: string) => Number((saldos as any[]).find((s) => s.moneda === moneda)?.total || 0);

  return {
    ventas: {
      unidades: Number(vm.unidades), propias: Number(vm.u_propias), deInversores: Number(vm.u_inversor),
      consignacion: Number(vm.u_consig), facturado: Number(vm.facturado),
    },
    ganancia: {
      autos, propias, deInversores, consignacion, parteInversores,
      otrosIngresos: suma.otro_ingreso, gastos: suma.gasto, comisiones, total: ganancia,
    },
    gastosPorCategoria,
    plata: {
      entro, cobros: suma.cobro_venta, aportes: suma.aporte_inversor, otrosIngresos: suma.otro_ingreso,
      salio, gastos: suma.gasto, autos: suma.autos, inversores: suma.pago_inversor, retiros: suma.retiro,
      diferencia: entro - salio,
      hoyArs: saldo("ARS"), hoyUsd: saldo("USD"),
    },
    vendedores: (vendedores as any[]).map((v) => ({
      vendedor: v.vendedor as string, unidades: Number(v.unidades), facturado: Number(v.facturado),
      margen: Number(v.margen), comision: Number(v.comision),
    })),
    inversores: (inversores as any[]).map((i) => ({
      id: Number(i.id), nombre: i.nombre as string, participacion: Number(i.participacion),
      unidades: Number(i.unidades), dejaron: Number(i.dejaron), suParte: Number(i.su_parte),
      pagado: pagado.get(Number(i.id)) || 0, enStock: Number(i.en_stock), capitalParado: Number(i.capital_parado),
    })),
  };
}

/** La ganancia de cada uno de los últimos meses, con la misma cuenta que el mes. */
export async function gananciaPorMes(mes: number, anio: number, sucursal: number | null, cuantos = 6) {
  const { hasta } = rango(mes, anio);
  const inicio = new Date(Date.UTC(anio, mes - cuantos, 1));
  const desde = inicio.toISOString().slice(0, 10);
  const porSuc = sucursal ? sql`AND v.sucursal_id = ${sucursal}` : sql``;

  const [ventas, caja] = await Promise.all([
    sql`SELECT to_char(v.fecha, 'YYYY-MM') AS periodo, count(*)::int AS unidades,
               COALESCE(SUM(${margen()} - ${parteInversor()} - v.comision), 0) AS total
        FROM ventas v
        JOIN v_vehiculos x ON x.id = v.vehiculo_id
        LEFT JOIN inversores i ON i.id = x.inversor_id
        WHERE v.estado = 'completada' AND v.fecha >= ${desde} AND v.fecha < ${hasta} ${porSuc}
        GROUP BY 1`,
    sql`SELECT to_char(fecha, 'YYYY-MM') AS periodo, tipo, categoria, COALESCE(SUM(equivalente_ars), 0) AS total
        FROM caja_movimientos
        WHERE tipo <> 'transferencia' AND fecha >= ${desde} AND fecha < ${hasta}
        GROUP BY 1, tipo, categoria`,
  ]);

  const meses = Array.from({ length: cuantos }, (_, k) => {
    const d = new Date(Date.UTC(anio, mes - cuantos + k, 1));
    return { periodo: d.toISOString().slice(0, 7), mes: d.getUTCMonth() + 1, anio: d.getUTCFullYear(), unidades: 0, ganancia: 0 };
  });
  const de = (p: string) => meses.find((m) => m.periodo === p);
  for (const v of ventas as any[]) {
    const m = de(v.periodo);
    if (m) { m.unidades = Number(v.unidades); m.ganancia += Number(v.total); }
  }
  for (const c of caja as any[]) {
    const m = de(c.periodo);
    if (!m) continue;
    const clase = claseDeMovimiento(c.tipo, c.categoria);
    if (clase === "otro_ingreso") m.ganancia += Number(c.total);
    if (clase === "gasto") m.ganancia -= Number(c.total);
  }
  return meses;
}
