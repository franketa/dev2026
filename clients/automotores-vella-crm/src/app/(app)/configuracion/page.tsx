import { avisoOk, avisoError } from "@/lib/aviso";
import { sql } from "@/lib/db";
import { requierePermiso } from "@/lib/auth";
import { plata, fecha, numero } from "@/lib/format";
import { Encabezado, KPI, GrillaKPI, Chip, Tabla, TH, TD, FilaVacia, Panel } from "@/components/ui";

export const dynamic = "force-dynamic";

import { revalidatePath } from "next/cache";
import { Boton, Campo, PanelTitulo } from "@/components/ui";
import { avisar, telegramConfigurado, tg } from "@/lib/telegram";
import { agenteConfigurado } from "@/lib/bot/agente";
import { transcripcionConfigurada } from "@/lib/bot/transcribir";
import { mandarResumen } from "@/lib/avisos";

export default async function Configuracion() {
  await requierePermiso("configuracion");
  const [e] = await sql`SELECT * FROM empresa WHERE id = 1`;
  const [cot] = await sql`SELECT * FROM cotizaciones ORDER BY fecha DESC LIMIT 1`;
  const [bol] = await sql`SELECT count(*)::int AS n, max(nro_boleto) AS ultimo, min(nro_boleto) AS primero FROM ventas`;

  async function guardar(fd: FormData) {
    "use server";
    await requierePermiso("configuracion");
    await sql`
      INSERT INTO empresa (id, razon_social, cuit, domicilio, localidad, provincia, telefono, email)
      VALUES (1, ${String(fd.get("razon_social"))}, ${String(fd.get("cuit"))},
              ${String(fd.get("domicilio"))}, ${String(fd.get("localidad"))},
              ${String(fd.get("provincia"))}, ${String(fd.get("telefono"))}, ${String(fd.get("email"))})
      ON CONFLICT (id) DO UPDATE SET
        razon_social = EXCLUDED.razon_social, cuit = EXCLUDED.cuit,
        domicilio = EXCLUDED.domicilio, localidad = EXCLUDED.localidad,
        provincia = EXCLUDED.provincia, telefono = EXCLUDED.telefono, email = EXCLUDED.email`;
    revalidatePath("/configuracion");
    await avisoOk("Datos de la empresa guardados");
  }

  /**
   * El próximo número de boleto, para seguir la numeración que se venía
   * usando en papel. Con «renumerar», los boletos ya cargados en el sistema
   * pasan a numerarse desde ese número, en el orden en que se cargaron.
   */
  async function guardarNumeracion(fd: FormData) {
    "use server";
    const usr = await requierePermiso("configuracion");
    const desde = Number(fd.get("boleto_proximo") || 0);
    if (!Number.isInteger(desde) || desde < 1) return avisoError("Poné un número entero, de 1 en adelante.");
    const renumerar = fd.get("renumerar") === "si";
    const r = await sql.begin(async (tx) => {
      if (renumerar) {
        // En dos pasos, para no chocar con un número que ya existe a mitad de camino.
        await tx`UPDATE ventas SET nro_boleto = -id`;
        await tx`UPDATE ventas v SET nro_boleto = n.nro
                 FROM (SELECT id, (${desde} - 1 + row_number() OVER (ORDER BY id))::int AS nro FROM ventas) n
                 WHERE n.id = v.id`;
      } else {
        const [m] = await tx`SELECT max(nro_boleto) AS ultimo FROM ventas`;
        if (m?.ultimo && desde <= Number(m.ultimo)) return `El último boleto cargado es el N° ${m.ultimo}: el próximo tiene que ser mayor, o tildá «renumerar».`;
      }
      const [m] = await tx`SELECT COALESCE(max(nro_boleto), 0) + 1 AS prox FROM ventas`;
      const prox = renumerar ? Number(m.prox) : desde;
      await tx`UPDATE empresa SET boleto_proximo = ${prox} WHERE id = 1`;
      await tx`INSERT INTO auditoria (usuario_id, entidad, entidad_id, accion, detalle)
               VALUES (${usr.id}, 'empresa', 1, 'numeracion_boleto',
                       ${renumerar ? `Boletos renumerados desde el N° ${desde}; el próximo es el ${prox}` : `Próximo boleto: N° ${prox}`})`;
      return null;
    });
    if (r) return avisoError(r);
    revalidatePath("/configuracion");
    await avisoOk(renumerar ? "Boletos renumerados" : "Numeración guardada");
  }

  async function guardarCotizacion(fd: FormData) {
    "use server";
    await requierePermiso("configuracion");
    const v = Number(fd.get("valor") || 0);
    if (!v) return avisoError("Poné el valor del dólar.");
    await sql`INSERT INTO cotizaciones (fecha, valor) VALUES (current_date, ${v})
              ON CONFLICT (fecha) DO UPDATE SET valor = EXCLUDED.valor`;
    revalidatePath("/configuracion");
    await avisoOk("Cotización actualizada");
  }

  async function guardarTelegram(fd: FormData) {
    "use server";
    await requierePermiso("configuracion");
    const chat = String(fd.get("telegram_chat") || "").trim() || null;
    await sql`UPDATE empresa SET telegram_chat = ${chat} WHERE id = 1`;
    revalidatePath("/configuracion");
    await avisoOk(chat ? "Chat de Telegram guardado. Probalo con el mensaje de prueba." : "Chat de Telegram borrado");
  }

  async function probarTelegram() {
    "use server";
    const usr = await requierePermiso("configuracion");
    const ok = await avisar(`✅ Prueba de avisos del sistema de Braian Vella. Mandada por ${usr.nombre}.`);
    if (ok) await avisoOk("Listo: el mensaje de prueba salió. Revisá el chat.");
    else await avisoError("No salió. Revisá que el bot esté en el chat y que el ID sea el correcto.");
  }

  async function resumenAhora() {
    "use server";
    await requierePermiso("configuracion");
    const ok = await mandarResumen();
    if (ok) await avisoOk("Resumen mandado");
    else await avisoError("No había nada para avisar hoy, o no se pudo mandar.");
  }

  const tokenOk = telegramConfigurado();
  const chatActual = e?.telegram_chat || process.env.TELEGRAM_CHAT_ID || "";

  // El asistente por audio: qué le falta para andar, dicho en la pantalla y no en un log.
  const yo = tokenOk ? await tg<any>("getMe") : null;
  const vinculados = tokenOk ? await sql`SELECT nombre FROM usuarios WHERE telegram_id IS NOT NULL AND activo ORDER BY nombre` : [];
  const asistente: { ok: boolean; texto: string }[] = !tokenOk ? [] : [
    agenteConfigurado()
      ? { ok: true, texto: "El agente está activo." }
      : { ok: false, texto: "Falta la clave de Claude en el servidor (ANTHROPIC_API_KEY): sin ella el bot solo manda avisos." },
    transcripcionConfigurada()
      ? { ok: true, texto: "Escucha audios." }
      : { ok: false, texto: "Falta la clave de ElevenLabs en el servidor (ELEVENLABS_API_KEY): sin ella solo entiende texto." },
    (process.env.CRM_PUBLIC_URL || "").startsWith("https://")
      ? { ok: true, texto: "Telegram sabe dónde mandarle los mensajes." }
      : { ok: false, texto: "Falta la dirección pública del sistema (CRM_PUBLIC_URL, con https): Telegram no tiene a dónde mandar los mensajes." },
    !yo ? { ok: false, texto: "No se pudo consultar el bot en Telegram." }
      : yo.can_read_all_group_messages
        ? { ok: true, texto: "Recibe los audios del grupo." }
        : { ok: false, texto: "El bot no recibe los audios que se mandan al grupo (sí por privado). Para que los reciba: en BotFather, /setprivacy → elegí el bot → Disable; después sacá el bot del grupo y volvé a agregarlo." },
    vinculados.length
      ? { ok: true, texto: "Usuarios vinculados: " + vinculados.map((v: any) => v.nombre).join(", ") + "." }
      : { ok: false, texto: "Todavía nadie vinculó su Telegram. Cada uno lo hace desde Mi cuenta." },
  ];

  return (
    <>
      <Encabezado titulo="Configuración" detalle="Los datos que salen impresos en los documentos." />
      <div className="grid lg:grid-cols-3 gap-4">
        <Panel className="lg:col-span-2">
          <PanelTitulo titulo="Datos de la empresa"
            detalle="La razón social y el CUIT se imprimen en cada boleto de compraventa. Se cargan una vez." />
          <form action={guardar} className="grid sm:grid-cols-2 gap-3">
            <Campo label="Razón social" ancho="sm:col-span-2">
              <input name="razon_social" className="campo" defaultValue={e?.razon_social || ""} />
            </Campo>
            <Campo label="CUIT"><input name="cuit" className="campo" defaultValue={e?.cuit || ""} /></Campo>
            <Campo label="Teléfono"><input name="telefono" className="campo" defaultValue={e?.telefono || ""} /></Campo>
            <Campo label="Domicilio" ancho="sm:col-span-2">
              <input name="domicilio" className="campo" defaultValue={e?.domicilio || ""} />
            </Campo>
            <Campo label="Localidad"><input name="localidad" className="campo" defaultValue={e?.localidad || ""} /></Campo>
            <Campo label="Provincia"><input name="provincia" className="campo" defaultValue={e?.provincia || ""} /></Campo>
            <Campo label="Email" ancho="sm:col-span-2">
              <input name="email" type="email" className="campo" defaultValue={e?.email || ""} />
            </Campo>
            <div className="sm:col-span-2"><Boton tipo="submit">Guardar</Boton></div>
          </form>
        </Panel>

        <Panel>
          <PanelTitulo titulo="Cotización del dólar"
            detalle="Se usa para convertir los movimientos en dólares." />
          <p className="text-[13px] mb-3">
            Última cargada: <b className="tabular">{cot ? plata(cot.valor) : "ninguna"}</b>
            {cot && <span className="text-[var(--c-tinta-tenue)]"> · {fecha(cot.fecha)}</span>}
          </p>
          <form action={guardarCotizacion} className="space-y-3">
            <Campo label="Valor de hoy">
              <input name="valor" type="number" step="0.01" className="campo"
                     defaultValue={cot?.valor || ""} />
            </Campo>
            <Boton tipo="submit" variante="suave">Actualizar</Boton>
          </form>
        </Panel>

        <Panel className="lg:col-span-3">
          <PanelTitulo titulo="Numeración del boleto"
            detalle="Para seguir con la numeración que ya venías usando en papel. Cada venta nueva toma el número que sigue." />
          <form action={guardarNumeracion} className="grid sm:grid-cols-3 gap-4 items-end">
            <Campo label="El próximo boleto sale con el N°">
              <input name="boleto_proximo" type="number" min="1" step="1" required className="campo"
                defaultValue={e?.boleto_proximo ?? (Number(bol?.ultimo || 0) + 1)} />
            </Campo>
            <label className="flex items-start gap-2 text-[12.5px] text-[var(--c-tinta-clara)] sm:col-span-2 pb-2">
              <input type="checkbox" name="renumerar" value="si" className="mt-0.5" />
              <span>
                Renumerar también los {bol?.n || 0} boletos ya cargados en el sistema, desde ese número
                {bol?.n ? `(hoy van del N° ${bol.primero} al ${bol.ultimo})` : ""}.
              </span>
            </label>
            <div><Boton tipo="submit" variante="suave">Guardar numeración</Boton></div>
          </form>
        </Panel>

        <Panel className="lg:col-span-3">
          <PanelTitulo titulo="Avisos por Telegram"
            detalle="Lead nuevo y cotización de usado, seña registrada, venta cerrada y cobros, en el momento. Cada mañana a las 9: señas por vencer, cuotas vencidas, autos con más de 60 días, postventa y leads sin contactar." />
          {!tokenOk ? (
            <p className="text-[13px] text-[var(--c-tinta-media)]">
              Falta conectar el bot: se configura una sola vez en el servidor (variable <code>TELEGRAM_BOT_TOKEN</code>).
            </p>
          ) : (
            <div className="grid sm:grid-cols-2 gap-6 items-start">
              <form action={guardarTelegram} className="space-y-3">
                <Campo label="Chat o grupo que recibe los avisos">
                  <input name="telegram_chat" className="campo" defaultValue={chatActual}
                    placeholder="-1001234567890" />
                </Campo>
                <p className="text-[11.5px] text-[var(--c-tinta-tenue)] leading-relaxed">
                  Lo ideal es un grupo con el equipo y el bot adentro. El ID de un grupo empieza con un guion.
                </p>
                <Boton tipo="submit">Guardar</Boton>
              </form>
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <form action={probarTelegram}><Boton tipo="submit" variante="suave">Mandar un mensaje de prueba</Boton></form>
                  <form action={resumenAhora}><Boton tipo="submit" variante="suave">Mandar el resumen de hoy</Boton></form>
                </div>
                <div className="pt-3 border-t border-[var(--c-borde)]">
                  <span className="etiqueta block mb-2">Asistente por audio</span>
                  <p className="text-[12.5px] text-[var(--c-tinta-media)] leading-relaxed mb-2">
                    El equipo le manda un audio al bot y un agente consulta o carga en el sistema, con el
                    usuario y los permisos de quien habla. Cada cambio se confirma con un botón antes de guardarse.
                  </p>
                  <ul className="space-y-1.5 text-[12.5px] leading-relaxed">
                    {asistente.map((a) => (
                      <li key={a.texto} className={a.ok ? "text-[var(--c-tinta-clara)]" : "text-[var(--c-amarillo)]"}>
                        {a.ok ? "✓" : "•"} {a.texto}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
