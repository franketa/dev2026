# Braian Vella CRM

Sistema de gestión para Braian Vella Automotores (Av. Ortiz y Paunero, Chivilcoy —
[@automotoresvella](https://www.instagram.com/automotoresvella/)). Stock, ventas, leads,
taller, caja e inversores, con el margen real de cada unidad calculado solo, y un asistente
por Telegram que entiende audios.

**Es una copia del CRM de Garrahan (`clients/garrahan-crm`) para la demo comercial**, sin
la conexión con un sitio web: no hay API pública de stock ni de leads. Los datos de arranque
son inventados (se borran con `scripts/limpiar-demo.mjs`).

Demo: https://automotores-vella.venturebyte.com.ar

## Stack

Next.js 16 (App Router, server components) · React 19 · Tailwind 4 · Postgres 16.
Sin ORM: SQL directo con `postgres`. Los cálculos pesados viven en una vista de la base,
no en la aplicación.

## Correr en local

```bash
npm install
export DATABASE_URL="postgres://usuario:clave@localhost:5432/vella_crm"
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

**2. Comprar un auto no es un gasto del mes.** Es cambiar plata por mercadería. En Reportes,
el ingreso del período es el **margen de lo vendido**, no el precio de venta, y la compra no
figura como egreso. En Caja sí sale la plata, porque son dos preguntas distintas:
*¿cuánta plata tengo?* y *¿estoy ganando?*.

**3. El vendedor no ve costos ni márgenes.** Los roles no son decorativos: `veCostos()` corta
las columnas y las pantallas sensibles. Un vendedor trabaja con stock, leads y ventas sin
ver cuánto se ganó en cada unidad.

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
él. Un vendedor sigue sin ver costos por Telegram. En el grupo no se muestran costos ni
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
| `CRM_PUBLIC_URL` | URL pública del CRM (links de propuestas y de los avisos, y el webhook del bot) |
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
