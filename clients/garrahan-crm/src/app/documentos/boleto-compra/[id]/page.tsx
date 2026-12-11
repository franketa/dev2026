import { notFound, redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { requierePermiso, veCostos } from "@/lib/auth";
import { plata, fecha, dominio, km as fkm } from "@/lib/format";
import { MEDIOS_PAGO } from "@/lib/constantes";
import BotonImprimir from "@/components/boton-imprimir";
import UnaHoja from "@/components/una-hoja";
import { enLetras } from "@/lib/letras";

export const dynamic = "force-dynamic";

const POR_CUENTA: Record<string, string> = {
  efectivo: "Efectivo",
  banco: "Transferencia bancaria",
  billetera: "Billetera virtual",
};

/**
 * Boleto de compra: el papel que se firma cuando la agencia le compra el auto
 * a un particular. Es el espejo del boleto de venta: acá el titular es EL
 * VENDEDOR y la agencia EL COMPRADOR. Va sobre el vehículo, igual que el
 * mandato, porque la compra es el alta de la unidad y no una venta.
 */
export default async function BoletoCompra({ params }: { params: Promise<any> }) {
  const u = await requierePermiso("vehiculos");
  const { id } = await params;
  // Lleva el precio de compra: lo ve quien ve costos.
  if (!veCostos(u)) redirect(`/vehiculos/${id}`);

  const [v] = await sql`SELECT * FROM vehiculos WHERE id = ${id}`;
  if (!v) notFound();
  // Un auto en consignación no se compró: su papel es el mandato.
  if (v.tipo_adquisicion === "consignacion") redirect(`/documentos/mandato/${id}`);

  const [pagos, emp] = await Promise.all([
    sql`SELECT m.*, cu.tipo AS cuenta_tipo
        FROM caja_movimientos m JOIN caja_cuentas cu ON cu.id = m.cuenta_id
        WHERE m.vehiculo_id = ${id} AND m.categoria = 'compra_unidad' AND m.tipo = 'egreso'
        ORDER BY m.fecha, m.id`,
    sql`SELECT * FROM empresa WHERE id = 1`,
  ]);
  const e = emp[0] || {};
  const agencia = e.razon_social || "Garrahan Automotores";

  const moneda: "ARS" | "USD" = v.moneda_compra === "USD" ? "USD" : "ARS";
  const precio = Number(v.valor_compra || 0);
  const cot = Number(v.cotizacion_compra || 1);
  // Cada pago, llevado a la moneda en que se pactó el precio.
  const enMoneda = (p: any) => {
    const m = Number(p.monto);
    if (p.moneda === moneda) return m;
    const c = Number(p.cotizacion) > 1 ? Number(p.cotizacion) : cot;
    return moneda === "ARS" ? m * c : c > 0 ? m / c : 0;
  };
  const pagado = pagos.reduce((a: number, p: any) => a + enMoneda(p), 0);
  const saldo = Math.max(0, precio - pagado);
  const forma = (p: any) =>
    MEDIOS_PAGO[String(p.forma_pago || "").trim().toLowerCase()] || p.forma_pago || POR_CUENTA[p.cuenta_tipo] || "—";

  const dia = new Date(v.fecha_ingreso);
  const faltan = [
    !v.titular && "el nombre del titular",
    !v.dni_titular && "su DNI",
    !v.titular_direccion && "su domicilio",
    !v.titular_localidad && "su localidad",
    !(precio > 0) && "el valor de compra",
  ].filter(Boolean) as string[];

  const L = ({ t, children }: any) => (
    <div className="flex gap-2 py-[2px]">
      <span className="text-[11px] uppercase tracking-wide text-gray-500 w-[120px] shrink-0 print:text-black">{t}</span>
      <span className="text-[12.5px] font-medium">{children ?? "—"}</span>
    </div>
  );
  const aviso = "rounded-lg border border-[var(--c-amarillo-borde)] bg-[var(--c-amarillo-fondo)] px-4 py-2.5 " +
    "text-[13px] text-[var(--c-tinta-clara)]";

  return (
    <div className="min-h-screen bg-[var(--c-fondo)] print:bg-white py-8 print:py-0">
      <div className="no-imprimir max-w-[800px] mx-auto mb-4 flex justify-between items-center px-6">
        <a href={`/vehiculos/${id}`} className="text-[13px] text-[var(--c-tinta-media)] hover:text-white">← Volver a la unidad</a>
        <BotonImprimir />
      </div>
      {(faltan.length > 0 || pagos.length === 0) && (
        <div className="no-imprimir max-w-[800px] mx-auto mb-4 px-6 space-y-2">
          {faltan.length > 0 && (
            <p className={aviso}>
              Falta {faltan.join(", ")}: sale en blanco.{" "}
              <a href={`/vehiculos/${id}/editar`} className="text-[var(--c-enlace)] underline">Completalo en la unidad</a>
              {" "}(paneles Titular registral y Precios) y volvé a abrir el boleto.
            </p>
          )}
          {pagos.length === 0 && precio > 0 && (
            <p className={aviso}>
              No hay pagos de esta compra registrados en Caja: la forma de pago sale con un
              renglón en blanco para completar a mano.
            </p>
          )}
        </div>
      )}

      <div className="hoja boleto max-w-[800px] mx-auto bg-white text-black p-10 rounded-lg print:rounded-none shadow-2xl print:shadow-none">
        <UnaHoja />
        {/* ------------------------------------------------------ encabezado */}
        <div className="flex items-start gap-4 border-b-2 border-black pb-3 mb-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="Garrahan" className="h-14 w-14 shrink-0" />
          <div>
            <h1 className="text-[19px] font-bold uppercase tracking-tight">{agencia}</h1>
            <p className="text-[11px] text-gray-700 mt-0.5">
              {e.domicilio || ""} {e.localidad ? `— ${e.localidad}` : ""}{e.provincia ? `, ${e.provincia}` : ""}
            </p>
            {e.cuit && <p className="text-[11px] text-gray-700">CUIT {e.cuit}</p>}
          </div>
          <div className="text-right ml-auto">
            <div className="text-[13px] font-bold uppercase">Boleto de compraventa</div>
            <div className="text-[11px] text-gray-700 mt-0.5">Compra N° C-{String(v.id).padStart(5, "0")}</div>
            <div className="text-[11px] text-gray-700">{fecha(v.fecha_ingreso)}</div>
          </div>
        </div>

        <p className="text-[11.5px] leading-snug mb-4 text-justify">
          En la ciudad de {e.localidad || "Chivilcoy"}, provincia de {e.provincia || "Buenos Aires"},
          a los {dia.getUTCDate()} días del mes de{" "}
          {dia.toLocaleDateString("es-AR", { month: "long", timeZone: "UTC" })} de{" "}
          {dia.getUTCFullYear()}, entre <b>{v.titular || "________________________"}</b>,
          en adelante <b>EL VENDEDOR</b>, y <b>{agencia}</b>, en adelante <b>EL COMPRADOR</b>,
          se conviene la compraventa del automotor que se detalla, sujeta a las condiciones
          que se establecen a continuación.
        </p>

        {/* --------------------------------------------------------- partes */}
        <div className="grid grid-cols-2 gap-8 mb-4">
          <div>
            <h2 className="text-[11px] font-bold uppercase border-b border-gray-300 pb-1 mb-1.5">El vendedor</h2>
            <L t="Nombre">{v.titular}</L>
            <L t="DNI / CUIT">{v.dni_titular}</L>
            <L t="Domicilio">{[v.titular_direccion, v.titular_localidad].filter(Boolean).join(", ") || null}</L>
            <L t="Teléfono">{v.titular_telefono}</L>
          </div>
          <div>
            <h2 className="text-[11px] font-bold uppercase border-b border-gray-300 pb-1 mb-1.5">El comprador</h2>
            <L t="Razón social">{agencia}</L>
            <L t="CUIT">{e.cuit}</L>
            <L t="Domicilio">{[e.domicilio, e.localidad].filter(Boolean).join(", ") || null}</L>
            <L t="Teléfono">{e.telefono}</L>
          </div>
        </div>

        {/* -------------------------------------------------------- vehículo */}
        <h2 className="text-[11px] font-bold uppercase border-b border-gray-300 pb-1 mb-1.5">El automotor</h2>
        <div className="grid grid-cols-2 gap-8 mb-4">
          <div>
            <L t="Marca">{v.marca}</L>
            <L t="Modelo">{v.modelo} {v.version || ""}</L>
            <L t="Año">{v.anio}</L>
            <L t="Dominio">{dominio(v.dominio)}</L>
          </div>
          <div>
            <L t="N° de motor">{v.nro_motor}</L>
            <L t="N° de chasis">{v.nro_chasis}</L>
            <L t="Color">{v.color}</L>
            <L t="Combustible">{v.combustible}</L>
            <L t="Kilometraje">{fkm(v.km)}</L>
          </div>
        </div>

        {/* ---------------------------------------------------------- precio */}
        <h2 className="text-[11px] font-bold uppercase border-b border-gray-300 pb-1 mb-1.5">Precio y forma de pago</h2>
        <table className="w-full text-[12px] mb-2">
          <tbody>
            <tr className="font-bold border-b-2 border-black">
              <td className="py-1">Precio convenido</td>
              <td className="py-1 text-right tabular">
                {precio > 0 ? plata(precio, moneda) : "________________"}
              </td>
            </tr>
          </tbody>
        </table>

        {precio > 0 && (
          <p className="text-[11px] italic mb-3">
            {moneda === "USD"
              ? `Son dólares estadounidenses ${enLetras(precio)}.`
              : `Son pesos ${enLetras(precio)} con 00/100.`}
          </p>
        )}

        {pagos.length > 0 ? (
          <>
            <table className="w-full text-[11.5px] mb-2">
              <thead>
                <tr className="border-b border-gray-300">
                  <th className="text-left py-1 text-[10.5px] uppercase text-gray-600">Abonado</th>
                  <th className="text-left py-1 text-[10.5px] uppercase text-gray-600">Fecha</th>
                  <th className="text-right py-1 text-[10.5px] uppercase text-gray-600">Importe</th>
                </tr>
              </thead>
              <tbody>
                {pagos.map((p: any) => (
                  <tr key={p.id} className="border-b border-gray-100">
                    <td className="py-1">{forma(p)}</td>
                    <td className="py-1 text-gray-600">{fecha(p.fecha)}</td>
                    <td className="py-1 text-right tabular">
                      {p.moneda === moneda
                        ? plata(p.monto, moneda)
                        : `${plata(p.monto, p.moneda === "USD" ? "USD" : "ARS")} (${plata(enMoneda(p), moneda)})`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <table className="w-full text-[11.5px] mb-4">
              <tbody>
                <tr className="font-bold">
                  <td className="py-1">{saldo > 0 ? "Saldo pendiente de pago" : "Precio totalmente abonado"}</td>
                  <td className="py-1 text-right tabular">{saldo > 0 ? plata(saldo, moneda) : ""}</td>
                </tr>
              </tbody>
            </table>
          </>
        ) : (
          <div className="flex items-end gap-2 text-[11.5px] mb-5 mt-3">
            <span className="shrink-0">Forma de pago:</span>
            <span className="flex-1 border-b border-dotted border-gray-500">&nbsp;</span>
          </div>
        )}

        {/* -------------------------------------------------------- cláusulas */}
        <h2 className="text-[11px] font-bold uppercase border-b border-gray-300 pb-1 mb-1.5">Condiciones</h2>
        <ol className="text-[10.5px] leading-snug space-y-1 mb-5 list-decimal pl-4 text-justify">
          <li>EL VENDEDOR declara ser titular del automotor y tener su libre disponibilidad, y que
            el mismo se encuentra libre de prendas, embargos, inhibiciones y de todo otro gravamen.</li>
          <li>EL VENDEDOR entrega en este acto la unidad junto con el título de propiedad, la cédula
            de identificación y el formulario 08 con firma certificada, y se obliga a suscribir toda
            otra documentación necesaria para la transferencia de dominio ante el Registro Nacional
            de la Propiedad del Automotor.</li>
          <li>Las multas, infracciones y deudas de patente anteriores a la fecha del presente
            quedan a cargo de EL VENDEDOR; las posteriores, a cargo de EL COMPRADOR.</li>
          <li>EL VENDEDOR responde por la legitimidad de la documentación entregada y por la
            autenticidad de las numeraciones de motor y chasis.</li>
          <li>EL COMPRADOR recibe el automotor en el estado en que se encuentra, que declara
            haber revisado, y desde su entrega asume la responsabilidad por su guarda y uso.</li>
        </ol>

        {/* ---------------------------------------------------------- firmas */}
        <div className="grid grid-cols-2 gap-16 mt-10">
          {[
            ["El vendedor", v.titular || "Firma y aclaración"],
            ["El comprador", agencia],
          ].map(([t, quien]) => (
            <div key={t} className="text-center">
              <div className="border-t border-black pt-2">
                <div className="text-[11px] font-semibold uppercase">{t}</div>
                <div className="text-[10px] text-gray-600 mt-0.5">{quien}</div>
              </div>
            </div>
          ))}
        </div>

        <p className="text-[9.5px] text-gray-500 text-center mt-5">
          Se firman dos ejemplares de un mismo tenor y a un solo efecto.
        </p>
      </div>
    </div>
  );
}
