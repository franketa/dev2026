import Link from "next/link";
import { sql } from "@/lib/db";
import { requierePermiso, veCostos, puede } from "@/lib/auth";
import { plata, plataCorta, numero, porcentaje } from "@/lib/format";
import { sucursalActiva } from "@/lib/sucursal";
import { numerosDelMes, gananciaPorMes } from "@/lib/numeros";
import {
  Encabezado, KPI, GrillaKPI, Panel, PanelTitulo, Tabla, TH, TD, Boton, Monto,
} from "@/components/ui";

export const dynamic = "force-dynamic";

const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

/** Un renglón de la cuenta: qué es y cuánto. Los que restan llevan el menos. */
function Renglon({ label, nota, valor, resta = false, fuerte = false, chico = false }: {
  label: string; nota?: string; valor: number; resta?: boolean; fuerte?: boolean; chico?: boolean;
}) {
  return (
    <div className={`flex items-baseline justify-between gap-4
      ${chico ? "py-1 pl-4 text-[12.5px]" : "py-2 text-[13px]"} ${fuerte ? "font-semibold" : ""}`}>
      <span className={chico ? "text-[var(--c-tinta-media)]" : "text-[var(--c-tinta-clara)]"}>
        {label}
        {nota && <span className="block text-[11.5px] font-normal text-[var(--c-tinta-tenue)]">{nota}</span>}
      </span>
      <span className={`tabular shrink-0 ${chico ? "text-[var(--c-tinta-media)]"
        : resta ? "text-[var(--c-rojo-alto)]" : "text-[var(--c-verde)]"}`}>
        {resta && valor !== 0 ? "− " : ""}{plata(Math.abs(valor))}
      </span>
    </div>
  );
}

/**
 * Los números del mes: la única pantalla que dice si se ganó o no.
 * La cuenta vive en lib/numeros.ts; acá solo se muestra.
 */
export default async function Numeros({ searchParams }: { searchParams: Promise<any> }) {
  const u = await requierePermiso("reportes");
  if (!veCostos(u)) {
    return <Panel><p className="text-[13px] text-[var(--c-tinta-media)] py-8 text-center">
      Tu perfil no tiene acceso a los números.</p></Panel>;
  }
  const p = await searchParams;
  const hoy = new Date();
  const mes = Math.min(12, Math.max(1, Number(p.mes) || hoy.getMonth() + 1));
  const anio = Number(p.anio) || hoy.getFullYear();
  const esteMes = mes === hoy.getMonth() + 1 && anio === hoy.getFullYear();

  // La sucursal elegida en el menú alcanza a las ventas. La caja es de toda la agencia.
  const suc = await sucursalActiva();
  const [n, porMes, [sucursal]] = await Promise.all([
    numerosDelMes(mes, anio, suc),
    gananciaPorMes(mes, anio, suc),
    suc ? sql`SELECT nombre FROM sucursales WHERE id = ${suc}` : Promise.resolve([null] as any[]),
  ]);
  const g = n.ganancia, pl = n.plata, v = n.ventas;
  const periodo = `${MESES[mes - 1]} ${anio}`;
  const maxMes = Math.max(1, ...porMes.map((m) => Math.abs(m.ganancia)));
  const conInversores = n.inversores.filter((i) => i.unidades > 0 || i.enStock > 0 || i.pagado > 0);
  const varios = [v.propias, v.deInversores, v.consignacion].filter((x) => x > 0).length > 1 || g.parteInversores !== 0;

  return (
    <>
      <Encabezado titulo="Números" detalle="Cuánto ganó la agencia en el mes y qué pasó con la plata. Un solo lugar."
        acciones={
          <a href={`/api/exportar/reporte?mes=${mes}&anio=${anio}${suc ? "&sucursal=" + suc : ""}`} download
            className="inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2
              text-[13px] font-semibold bg-[var(--c-activo)] hover:bg-[var(--c-activo-alto)] text-[var(--c-tinta-clara)]
              border border-[var(--c-borde)] transition-colors">
            Exportar a Excel
          </a>
        } />

      {/* ---------------------------------------------------------- período */}
      <form action="/reportes" className="flex flex-wrap items-center gap-2 mb-5">
        <select name="mes" defaultValue={mes} className="campo w-auto" aria-label="Mes">
          {MESES.map((m, i) => <option key={i} value={i + 1}>{m}</option>)}
        </select>
        <select name="anio" defaultValue={anio} className="campo w-auto" aria-label="Año">
          {[hoy.getFullYear() + 1, hoy.getFullYear(), hoy.getFullYear() - 1, hoy.getFullYear() - 2]
            .map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <Boton tipo="submit" variante="suave">Ver mes</Boton>
        {sucursal && (
          <span className="text-[12px] text-[var(--c-tinta-tenue)]">
            Ventas de {sucursal.nombre}. Los gastos y la caja son de toda la agencia.
          </span>
        )}
      </form>

      <GrillaKPI cols={3}>
        <KPI label={esteMes ? "Ganancia del mes" : `Ganancia de ${MESES[mes - 1].toLowerCase()}`}
             valor={<Monto valor={g.total} signo />}
             tono={g.total > 0 ? "verde" : g.total < 0 ? "rojo" : undefined}
             detalle="lo que dejaron los autos menos los gastos" />
        <KPI label="Autos vendidos" valor={numero(v.unidades)} href="/ventas?estado=completada"
             detalle={v.unidades > 0 ? `${plataCorta(v.facturado)} en ventas` : "sin ventas cerradas"} />
        <KPI label="Plata en caja hoy" valor={plataCorta(pl.hoyArs)} href={puede(u, "caja") ? "/caja" : undefined}
             detalle={pl.hoyUsd !== 0 ? `más ${plata(pl.hoyUsd, "USD")}` : "en pesos"} />
      </GrillaKPI>

      <div className="grid lg:grid-cols-2 gap-4 mt-4">
        {/* ------------------------------------------------------ la ganancia */}
        <Panel>
          <PanelTitulo titulo="¿Cuánto ganamos?" detalle={periodo} />
          <div className="divide-y divide-[var(--c-borde-suave)]">
            <div>
              <Renglon label="Lo que dejaron los autos vendidos" valor={g.autos}
                nota={`${numero(v.unidades)} ${v.unidades === 1 ? "auto" : "autos"}: precio de venta menos lo que costó cada uno`} />
              {varios && (
                <div className="pb-2">
                  {v.propias > 0 && <Renglon chico label={`${numero(v.propias)} de la agencia`} valor={g.propias} />}
                  {v.deInversores > 0 && <Renglon chico label={`${numero(v.deInversores)} de inversores`} valor={g.deInversores} />}
                  {v.consignacion > 0 && <Renglon chico label={`${numero(v.consignacion)} en consignación (comisión)`} valor={g.consignacion} />}
                  {g.parteInversores !== 0 && <Renglon chico resta label="Parte que es de los inversores" valor={g.parteInversores} />}
                </div>
              )}
            </div>
            {g.otrosIngresos !== 0 && (
              <Renglon label="Otros ingresos" nota="Taller a terceros y otros cobros" valor={g.otrosIngresos} />
            )}
            <Renglon resta label="Gastos del negocio" nota="Sueldos, alquiler, publicidad, impuestos…" valor={g.gastos} />
            {g.comisiones !== 0 && <Renglon resta label="Comisiones a vendedores" valor={g.comisiones} />}
          </div>
          <div className="flex items-baseline justify-between gap-4 pt-3 mt-1 border-t-2 border-[var(--c-borde)] text-[15px] font-semibold">
            <span>Ganancia del mes</span>
            <Monto valor={g.total} signo />
          </div>
          <p className="mt-4 pt-3 border-t border-[var(--c-borde)] text-[11.5px] text-[var(--c-tinta-tenue)] leading-relaxed">
            Comprar o preparar un auto no es un gasto del mes: es lo que costó ese auto y se descuenta
            el día que se vende. Lo que se le paga a un inversor y lo que retiran los dueños tampoco es gasto.
          </p>
        </Panel>

        {/* --------------------------------------------------------- la plata */}
        <Panel>
          <PanelTitulo titulo="¿Qué pasó con la plata?" detalle={`Lo que entró y salió de la caja en ${periodo.toLowerCase()}`} />
          <div className="divide-y divide-[var(--c-borde-suave)]">
            <div>
              <Renglon label="Entró a la caja" valor={pl.entro} />
              <div className="pb-2">
                {pl.cobros !== 0 && <Renglon chico label="Cobros de ventas y señas" valor={pl.cobros} />}
                {pl.aportes !== 0 && <Renglon chico label="Plata que pusieron inversores" valor={pl.aportes} />}
                {pl.otrosIngresos !== 0 && <Renglon chico label="Otros ingresos" valor={pl.otrosIngresos} />}
              </div>
            </div>
            <div>
              <Renglon resta label="Salió de la caja" valor={pl.salio} />
              <div className="pb-2">
                {pl.gastos !== 0 && <Renglon chico label="Gastos del negocio" valor={pl.gastos} />}
                {pl.autos !== 0 && <Renglon chico label="Compra y preparación de autos" valor={pl.autos} />}
                {pl.inversores !== 0 && <Renglon chico label="Pagos a inversores" valor={pl.inversores} />}
                {pl.retiros !== 0 && <Renglon chico label="Retiros de los dueños" valor={pl.retiros} />}
              </div>
            </div>
          </div>
          <div className="flex items-baseline justify-between gap-4 pt-3 mt-1 border-t-2 border-[var(--c-borde)] text-[15px] font-semibold">
            <span>{pl.diferencia >= 0 ? "Quedó más plata en la caja" : "Quedó menos plata en la caja"}</span>
            <Monto valor={pl.diferencia} signo />
          </div>
          <p className="mt-4 pt-3 border-t border-[var(--c-borde)] text-[11.5px] text-[var(--c-tinta-tenue)] leading-relaxed">
            Que haya salido más plata de la que entró no quiere decir que se perdió: puede haberse usado
            para comprar autos, pagarle a un inversor o que la hayan retirado los dueños. Si se ganó o no
            lo dice la cuenta de al lado. Los dólares van convertidos a pesos con la cotización de cada movimiento.
          </p>
        </Panel>
      </div>

      <div className="grid lg:grid-cols-2 gap-4 mt-4">
        {/* ----------------------------------------------------------- gastos */}
        <Panel>
          <PanelTitulo titulo="En qué se gastó" detalle={`Gastos del negocio de ${periodo.toLowerCase()}`}
            accion={puede(u, "caja")
              ? <Link href="/caja" className="text-[12.5px] text-[var(--c-enlace)] hover:underline whitespace-nowrap">Ver la caja →</Link>
              : undefined} />
          {n.gastosPorCategoria.length === 0 ? (
            <p className="text-[13px] text-[var(--c-tinta-tenue)] py-8 text-center">Sin gastos cargados en el mes.</p>
          ) : (
            <div className="space-y-2.5">
              {n.gastosPorCategoria.map((c) => (
                <div key={c.categoria || "sin"}>
                  <div className="flex items-baseline justify-between gap-3 mb-1">
                    <span className="text-[12.5px] text-[var(--c-tinta-clara)]">{c.label}</span>
                    <span className="text-[12.5px] tabular text-[var(--c-tinta-media)] shrink-0">
                      {plata(c.total)}
                      <span className="text-[11px] text-[var(--c-tinta-tenue)] ml-2">
                        {porcentaje(g.gastos > 0 ? (c.total / g.gastos) * 100 : 0, 0)}
                      </span>
                    </span>
                  </div>
                  <div className="h-1 rounded-full bg-[var(--c-borde)] overflow-hidden">
                    <div className="h-full rounded-full bg-[var(--c-rojo)]"
                      style={{ width: `${g.gastos > 0 ? Math.max(0, (c.total / g.gastos) * 100) : 0}%` }} />
                  </div>
                </div>
              ))}
              <div className="flex justify-between pt-3 mt-1 border-t border-[var(--c-borde)] font-semibold text-[13px]">
                <span>Total</span>
                <span className="tabular">{plata(g.gastos)}</span>
              </div>
            </div>
          )}
        </Panel>

        {/* -------------------------------------------------------- mes a mes */}
        <Panel>
          <PanelTitulo titulo="Ganancia mes a mes" detalle="Los últimos 6 meses, con la misma cuenta" />
          <div className="flex items-end gap-2 h-[210px] pt-4 overflow-x-auto">
            {porMes.map((m) => (
              <Link key={m.periodo} href={`/reportes?mes=${m.mes}&anio=${m.anio}`}
                className="flex-1 min-w-[46px] h-full flex flex-col items-center justify-end gap-1.5 group">
                <span className={`text-[11px] tabular ${m.ganancia < 0 ? "text-[var(--c-rojo-alto)]" : "text-[var(--c-tinta-media)]"}`}>
                  {plataCorta(m.ganancia)}
                </span>
                <div className={`w-full rounded-t-md min-h-[3px] group-hover:opacity-80
                  ${m.ganancia >= 0 ? "bg-[var(--c-verde)]" : "bg-[var(--c-rojo)]"}
                  ${m.mes === mes && m.anio === anio ? "" : "opacity-50"}`}
                  style={{ height: `${(Math.abs(m.ganancia) / maxMes) * 62}%` }} />
                <span className="text-[10.5px] text-[var(--c-tinta-tenue)] whitespace-nowrap">
                  {MESES[m.mes - 1].slice(0, 3)} {String(m.anio).slice(2)}
                </span>
                <span className="text-[10.5px] text-[var(--c-tinta-apagada)]">
                  {m.unidades} {m.unidades === 1 ? "auto" : "autos"}
                </span>
              </Link>
            ))}
          </div>
        </Panel>
      </div>

      {/* ----------------------------------------------------- por vendedor */}
      {n.vendedores.length > 0 && (
        <div className="mt-6">
          <h2 className="text-[15px] font-semibold mb-3">Por vendedor</h2>
          <Tabla>
            <thead>
              <tr>
                <TH>Vendedor</TH><TH alinear="right">Autos</TH><TH alinear="right">Vendió por</TH>
                <TH alinear="right">Dejaron</TH><TH alinear="right">Su comisión</TH>
              </tr>
            </thead>
            <tbody>
              {n.vendedores.map((c) => (
                <tr key={c.vendedor} className="hover:bg-[var(--c-hover)]">
                  <TD className="font-medium">{c.vendedor}</TD>
                  <TD alinear="right">{numero(c.unidades)}</TD>
                  <TD alinear="right" className="text-[var(--c-tinta-media)]">{plata(c.facturado)}</TD>
                  <TD alinear="right"><Monto valor={c.margen} signo /></TD>
                  <TD alinear="right">{plata(c.comision)}</TD>
                </tr>
              ))}
            </tbody>
          </Tabla>
        </div>
      )}

      {/* ----------------------------------------------------- por inversor */}
      {conInversores.length > 0 && (
        <div className="mt-6">
          <h2 className="text-[15px] font-semibold mb-1">Por inversor</h2>
          <p className="text-[12.5px] text-[var(--c-tinta-tenue)] mb-3 max-w-3xl leading-relaxed">
            Lo que dejaron sus autos vendidos en el mes, cuánto de eso es suyo y cuánto se le pagó.
          </p>
          <Tabla>
            <thead>
              <tr>
                <TH>Inversor</TH>
                <TH alinear="right">Vendidos en el mes</TH>
                <TH alinear="right">Dejaron</TH>
                <TH alinear="right">Su parte</TH>
                <TH alinear="right">Se le pagó en el mes</TH>
                <TH alinear="right">En stock</TH>
                <TH alinear="right">Capital parado</TH>
              </tr>
            </thead>
            <tbody>
              {conInversores.map((i) => (
                <tr key={i.id} className="hover:bg-[var(--c-hover)]">
                  <TD className="font-medium">
                    <Link href="/inversores" className="hover:text-[var(--c-primario)]">{i.nombre}</Link>
                  </TD>
                  <TD alinear="right">{numero(i.unidades)}</TD>
                  <TD alinear="right"><Monto valor={i.dejaron} signo /></TD>
                  <TD alinear="right">
                    {i.participacion > 0 ? (
                      <>{plata(i.suParte)} <span className="text-[11px] text-[var(--c-tinta-tenue)]">({porcentaje(i.participacion, 0)})</span></>
                    ) : <span className="text-[var(--c-tinta-tenue)]" title="No tiene cargada su parte de la ganancia">—</span>}
                  </TD>
                  <TD alinear="right" className="text-[var(--c-tinta-media)]">{plata(i.pagado)}</TD>
                  <TD alinear="right">{numero(i.enStock)}</TD>
                  <TD alinear="right" className="text-[var(--c-tinta-media)]">{plata(i.capitalParado)}</TD>
                </tr>
              ))}
            </tbody>
          </Tabla>
        </div>
      )}
    </>
  );
}
