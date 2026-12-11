# Garrahan CRM

Sistema de gestión para Garrahan Automotores (Chivilcoy). Stock, ventas, leads, taller,
caja e inversores, con el margen real de cada unidad calculado solo.

Hecho a medida para un solo cliente. Reemplaza el intento anterior sobre Twenty, que no
podía dar acciones contextuales, generación de documentos ni pantallas por módulo.

## Stack

Next.js 16 (App Router, server components) · React 19 · Tailwind 4 · Postgres 16.
Sin ORM: SQL directo con `postgres`. Los cálculos pesados viven en una vista de la base,
no en la aplicación.

## Correr en local

```bash
npm install
export DATABASE_URL="postgres://usuario:clave@localhost:5432/garrahan_crm"
ADMIN_PASSWORD="una-clave" node scripts/setup-db.mjs   # crea esquema + datos de arranque
npm run dev
```

`setup-db.mjs` es idempotente: se puede correr de nuevo sin duplicar nada. La contraseña
inicial **no está en el código**, va por variable de entorno.

## Cómo está organizado

```
db/schema.sql        Esquema completo + vistas de cálculo
scripts/setup-db.mjs Instalación y datos de arranque
src/lib/             db, auth (roles), formatos es-AR, vocabulario del negocio
src/lib/bot/         El asistente de Telegram (ver «El asistente por audio»)
src/components/      ui.tsx (KPI, Chip, Tabla, Progreso…), sidebar, selects
src/app/(app)/       Las pantallas, todas detrás de sesión
src/app/documentos/  Boleto de compraventa (imprimible, fuera del layout)
```

## Las tres decisiones que ordenan todo

**1. El costo se carga desde el auto.** No desde la caja. El usuario piensa "este auto tuvo
un gasto", no "hubo un movimiento de caja que pertenece a un auto". La ficha del vehículo
tiene el botón «Agregar costo» y el margen se recalcula en el momento.

**2. Comprar un auto no es un gasto del mes.** Es cambiar plata por mercadería. La ganancia
del mes es el **margen de lo vendido** menos los gastos del negocio, y la compra no figura como
gasto. Tampoco lo que se le paga a un inversor ni lo que retiran los dueños.

**La ganancia se calcula en un solo lugar:** `src/lib/numeros.ts`, que alimenta la pantalla
**Números** (`/reportes`). Ahí están las dos preguntas juntas: *¿cuánto ganamos?* y *¿qué pasó
con la plata?* (lo que entró y salió de la caja, por motivo). Caja muestra saldos y movimientos,
no un resultado: antes mostraba «ingresos − egresos» como resultado del mes y daba negativo al
comprar un auto o pagarle a un inversor.

**3. El vendedor no ve costos ni márgenes.** Los roles no son decorativos: `veCostos()` corta
las columnas y las pantallas sensibles. Felipe trabaja con stock, leads y ventas sin ver
cuánto se ganó en cada unidad.

## Cálculos en la base

`v_vehiculos` resuelve en SQL lo que antes hacía un cron: costo total, margen, margen %,
días en playón y el semáforo (verde / +30 / +60 / +90). Es una sola fuente de verdad y no
hay nada que sincronizar.

`v_saldos` hace lo mismo con la caja, incluyendo las transferencias internas recibidas.

## Roles

| Rol | Ve |
|---|---|
| Dueño / Gerente | Todo |
| Vendedor | Stock, clientes, sus leads y los sin asignar, ventas. **Sin costos ni márgenes** |
| Administrativo | Caja, cobranzas, deudas, proveedores, reportes |
| Taller | Solo preparación de unidades |
| Referente | Stock sin costos y solo sus leads |
| Reportes | Reportes y todos los datos para corregir. No administra usuarios ni configuración |

Cada pantalla pide su permiso con `requierePermiso()`: el menú esconde, pero el
servidor es el que corta.

## Documentos

Boleto, recibo y mandato llevan el logo (`public/logo.png`). Un cobro hecho mientras
la operación está en **Reserva** es seña: sale como *Recibo de seña* con la fecha
hasta la que vale la reserva (7 días por defecto, se extiende desde la venta).

El boleto de compraventa se genera en `/documentos/boleto/[id]` y se imprime desde el
navegador (Imprimir → Guardar como PDF). Sin librería de PDF: es una hoja con estilos de
impresión. La razón social y el CUIT salen de Configuración, se cargan una vez.

Incluye el importe en letras, que un boleto sin eso no sirve.

Cuando la agencia es la que compra (le compra el auto a un particular), el papel es el
**boleto de compra**, en `/documentos/boleto-compra/[id]` sobre la unidad y no sobre una
venta: el titular cargado en la unidad es el vendedor y la agencia la compradora. Sale el
botón en las unidades de compra directa, para quien ve costos. El precio es el valor de
compra y los pagos son los egresos de Caja de esa unidad con categoría `compra_unidad`;
si no hay ninguno, la forma de pago sale con un renglón en blanco.

## La web

`garrahanautomotores.com.ar` lee el stock de acá (`/api/publico/vehiculos`, sin costos
ni datos del titular). Se publica lo que está **disponible** y tildado *Publicar en la
web*; al señarse o venderse sale solo. Las fotos se guardan en la base
(`vehiculo_fotos`) porque el contenedor no tiene volumen, y se sirven en `/api/fotos/:id`.

El cotizador de *Vendé tu auto* manda la consulta al servidor del sitio, que la pasa a
`/api/publico/leads` con la clave compartida `WEB_API_KEY`.

## Telegram

Avisos en el momento (lead nuevo y cotización de usado, seña, cobro, venta cerrada o
cancelada) y un resumen a las 9 (señas por vencer, cuotas vencidas, autos de +60 días,
postventa, leads sin contactar). El reloj está en `src/instrumentation.ts`; cada resumen
se manda una vez por día (`avisos_enviados`). El chat se elige en Configuración.

## El asistente por audio

El mismo bot también escucha. Alguien del equipo le manda un audio («vino Juan Pérez por
la Amarok, entrega un Gol 2015, llamarlo el viernes»), se transcribe con ElevenLabs y un
agente (Claude) lo resuelve contra el sistema: consulta stock, leads, clientes y ventas, y
prepara altas de leads, seguimientos, reservas, ventas y cobros.

```
src/app/api/telegram/webhook   Donde Telegram deja cada mensaje y cada botón tocado
src/lib/bot/index.ts           Quién habla, en qué chat, la conversación y las confirmaciones
src/lib/bot/transcribir.ts     Audio → texto
src/lib/bot/agente.ts          El bucle de Claude con las herramientas
src/lib/bot/herramientas.ts    Lo que el agente puede consultar y cambiar
src/lib/leads-operar.ts        Las operaciones de leads (las usan las pantallas y el agente)
src/lib/ventas-operar.ts       Las de ventas y cobros (ídem)
```

**Actúa como la persona que le habla.** Cada usuario vincula su Telegram desde *Mi
cuenta* (un código de un solo uso). El agente trabaja con ese usuario: usa `puede()`,
`leadsVisibles()` y las mismas operaciones que las pantallas, así que no puede más que
él. Felipe sigue sin ver costos por Telegram. En el grupo no se muestran costos ni
márgenes a nadie: se piden por privado.

**Nada se guarda sin confirmar.** Una herramienta de cambio no ejecuta: valida el pedido
contra la base y arma un renglón («Seña: Efectivo $ 2.000.000 → cuenta Efectivo»). La
respuesta lleva ese detalle y los botones Confirmar / Cancelar; recién al confirmar —y
solo quien lo pidió— corre la operación. El detalle lo arma el código, no el modelo: lo
que se lee es lo que se ejecuta. Una propuesta se cae sola a la hora, o si la persona
sigue hablando.

**Dónde atiende.** En un chat privado con el bot y en el chat del equipo (el de
Configuración). En el grupo solo reacciona a audios, a respuestas a sus mensajes y cuando
lo nombran. Para que le lleguen los audios del grupo hay que apagarle el modo privacidad
en BotFather (`/setprivacy` → Disable) y volver a agregarlo al grupo.

El webhook se registra solo al arrancar si están las claves. Configuración muestra qué
le falta al asistente para andar.

## Variables de entorno

| Variable | Para qué |
|---|---|
| `DATABASE_URL` | Postgres |
| `CRM_PUBLIC_URL` | URL pública del CRM (links de fotos y de los avisos, y el webhook del bot) |
| `WEB_API_KEY` | Clave compartida con el sitio para cargar leads. La misma va en el sitio |
| `TELEGRAM_BOT_TOKEN` | Token del bot. Sin esto no hay avisos |
| `TELEGRAM_CHAT_ID` | Chat por defecto, si no se elige uno en Configuración |
| `ANTHROPIC_API_KEY` | Clave de Claude. Sin esto el bot no atiende: solo manda avisos |
| `ELEVENLABS_API_KEY` | Clave de ElevenLabs para transcribir. Sin esto el asistente solo entiende texto |

## Deploy

El contenedor aplica `db/schema.sql` al arrancar (`setup-db.mjs --solo-esquema`), así
las columnas nuevas llegan solas con cada deploy.

Coolify sobre `venturebyte`, build por Dockerfile desde este subdirectorio.
La base es un Postgres gestionado por Coolify; la app la encuentra por red interna
vía `DATABASE_URL`.
