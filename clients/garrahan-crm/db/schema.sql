-- ============================================================================
-- Garrahan CRM — esquema
-- Postgres 16. Todo en español, como lo lee el cliente.
-- ============================================================================

-- ---------------------------------------------------------------- empresa
CREATE TABLE IF NOT EXISTS empresa (
  id            int PRIMARY KEY DEFAULT 1,
  razon_social  text NOT NULL DEFAULT 'Garrahan Automotores',
  cuit          text,
  domicilio     text,
  localidad     text DEFAULT 'Chivilcoy',
  provincia     text DEFAULT 'Buenos Aires',
  telefono      text,
  email         text,
  logo_url      text,
  CONSTRAINT empresa_unica CHECK (id = 1)
);

CREATE TABLE IF NOT EXISTS sucursales (
  id       serial PRIMARY KEY,
  nombre   text NOT NULL,
  direccion text,
  activa   boolean NOT NULL DEFAULT true
);

-- Roles: dueno ve todo; vendedor no ve costos ni margenes; taller solo
-- preparacion; administrativo caja y cobranzas.
CREATE TABLE IF NOT EXISTS usuarios (
  id            serial PRIMARY KEY,
  nombre        text NOT NULL,
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  rol           text NOT NULL DEFAULT 'vendedor'
                CHECK (rol IN ('dueno','gerente','vendedor','administrativo','taller')),
  sucursal_id   int REFERENCES sucursales(id),
  telefono      text,
  meta_unidades int DEFAULT 0,
  comision_pct  numeric(5,2) DEFAULT 0,
  activo        boolean NOT NULL DEFAULT true,
  creado_en     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sesiones (
  token      text PRIMARY KEY,
  usuario_id int NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira_en  timestamptz NOT NULL,
  creado_en  timestamptz NOT NULL DEFAULT now()
);

-- ------------------------------------------------------------ inversores
CREATE TABLE IF NOT EXISTS inversores (
  id      serial PRIMARY KEY,
  nombre  text NOT NULL,
  tipo    text NOT NULL DEFAULT 'externo' CHECK (tipo IN ('propio','externo')),
  contacto text,
  activo  boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS inversor_movimientos (
  id            serial PRIMARY KEY,
  inversor_id   int NOT NULL REFERENCES inversores(id),
  tipo          text NOT NULL CHECK (tipo IN ('aporte','retiro','compra','venta','prestamo','devolucion')),
  monto         numeric(16,2) NOT NULL,
  moneda        text NOT NULL DEFAULT 'ARS' CHECK (moneda IN ('ARS','USD')),
  cotizacion    numeric(12,2) DEFAULT 1,
  descripcion   text,
  fecha         date NOT NULL DEFAULT current_date,
  vehiculo_id   int,
  contraparte_id int REFERENCES inversores(id),
  devuelto      boolean NOT NULL DEFAULT false,
  creado_en     timestamptz NOT NULL DEFAULT now()
);

-- ------------------------------------------------------ catalogo y terceros
CREATE TABLE IF NOT EXISTS catalogo_marcas (
  id     serial PRIMARY KEY,
  nombre text NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS catalogo_modelos (
  id       serial PRIMARY KEY,
  marca_id int NOT NULL REFERENCES catalogo_marcas(id) ON DELETE CASCADE,
  nombre   text NOT NULL,
  UNIQUE (marca_id, nombre)
);

CREATE TABLE IF NOT EXISTS proveedores (
  id       serial PRIMARY KEY,
  nombre   text NOT NULL,
  rubro    text,
  cuit     text,
  telefono text,
  email    text,
  activo   boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS clientes (
  id        serial PRIMARY KEY,
  nombre    text NOT NULL,
  apellido  text,
  dni_cuit  text,
  telefono  text,
  email     text,
  direccion text,
  localidad text,
  notas     text,
  creado_en timestamptz NOT NULL DEFAULT now()
);

-- -------------------------------------------------------------- vehiculos
CREATE TABLE IF NOT EXISTS vehiculos (
  id              serial PRIMARY KEY,
  dominio         text,
  marca           text NOT NULL,
  modelo          text NOT NULL,
  version         text,
  anio            int,
  km              int DEFAULT 0,
  color           text,
  combustible     text,
  transmision     text,
  nro_motor       text,
  nro_chasis      text,
  titular         text,
  dni_titular     text,
  condicion       text NOT NULL DEFAULT 'usado' CHECK (condicion IN ('0km','usado')),
  tipo_adquisicion text NOT NULL DEFAULT 'compra_directa'
                  CHECK (tipo_adquisicion IN ('compra_directa','permuta','consignacion')),
  fecha_ingreso   date NOT NULL DEFAULT current_date,
  sucursal_id     int REFERENCES sucursales(id),
  inversor_id     int REFERENCES inversores(id),
  proveedor_id    int REFERENCES proveedores(id),
  valor_compra    numeric(16,2) NOT NULL DEFAULT 0,
  precio_venta    numeric(16,2) DEFAULT 0,
  precio_minimo   numeric(16,2),
  moneda_compra   text NOT NULL DEFAULT 'ARS' CHECK (moneda_compra IN ('ARS','USD')),
  cotizacion_compra numeric(12,2) DEFAULT 1,
  estado          text NOT NULL DEFAULT 'disponible'
                  CHECK (estado IN ('disponible','reservado','en_revision','en_taller','en_detailing','vendido','baja','promocion')),
  observaciones   text,
  creado_en       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vehiculos_estado_idx   ON vehiculos(estado);
CREATE INDEX IF NOT EXISTS vehiculos_sucursal_idx ON vehiculos(sucursal_id);
CREATE INDEX IF NOT EXISTS vehiculos_dominio_idx  ON vehiculos(lower(dominio));

-- El costo se carga DESDE el auto. Esa es la puerta de entrada natural.
CREATE TABLE IF NOT EXISTS vehiculo_costos (
  id           serial PRIMARY KEY,
  vehiculo_id  int NOT NULL REFERENCES vehiculos(id) ON DELETE CASCADE,
  tipo         text NOT NULL,
  detalle      text,
  proveedor_id int REFERENCES proveedores(id),
  fecha        date NOT NULL DEFAULT current_date,
  monto        numeric(16,2) NOT NULL,
  origen       text NOT NULL DEFAULT 'manual' CHECK (origen IN ('manual','taller')),
  orden_id     int,
  creado_en    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS costos_vehiculo_idx ON vehiculo_costos(vehiculo_id);

CREATE TABLE IF NOT EXISTS vehiculo_documentos (
  id          serial PRIMARY KEY,
  vehiculo_id int NOT NULL REFERENCES vehiculos(id) ON DELETE CASCADE,
  nombre      text NOT NULL,
  tipo        text,
  archivo     text NOT NULL,
  subido_en   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vehiculo_ficha (
  vehiculo_id int PRIMARY KEY REFERENCES vehiculos(id) ON DELETE CASCADE,
  vtv         boolean DEFAULT false,
  vtv_vence   date,
  titulo      boolean DEFAULT false,
  cedula      boolean DEFAULT false,
  form_08     boolean DEFAULT false,
  informe_dominio boolean DEFAULT false,
  deuda_patentes  numeric(16,2) DEFAULT 0,
  infracciones    numeric(16,2) DEFAULT 0,
  prenda      boolean DEFAULT false,
  notas       text
);

-- ----------------------------------------------------------------- taller
CREATE TABLE IF NOT EXISTS ordenes_taller (
  id            serial PRIMARY KEY,
  vehiculo_id   int NOT NULL REFERENCES vehiculos(id) ON DELETE CASCADE,
  estado        text NOT NULL DEFAULT 'en_revision'
                CHECK (estado IN ('en_revision','en_taller','en_detailing','completado')),
  fecha_ingreso date NOT NULL DEFAULT current_date,
  fecha_salida  date,
  notas         text,
  creada_por    int REFERENCES usuarios(id),
  creado_en     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS orden_items (
  id           serial PRIMARY KEY,
  orden_id     int NOT NULL REFERENCES ordenes_taller(id) ON DELETE CASCADE,
  tarea        text NOT NULL,
  hecho        boolean NOT NULL DEFAULT false,
  costo        numeric(16,2) DEFAULT 0,
  proveedor_id int REFERENCES proveedores(id),
  posicion     int NOT NULL DEFAULT 0
);

-- ------------------------------------------------------------------ leads
CREATE TABLE IF NOT EXISTS leads (
  id             serial PRIMARY KEY,
  cliente_id     int REFERENCES clientes(id),
  nombre         text NOT NULL,
  telefono       text,
  email          text,
  origen         text NOT NULL DEFAULT 'showroom',
  etapa          text NOT NULL DEFAULT 'captacion'
                 CHECK (etapa IN ('captacion','calificacion','negociacion','cierre','cerrado')),
  estado         text NOT NULL DEFAULT 'nuevo'
                 CHECK (estado IN ('nuevo','contactado','sin_respuesta','calificado','visita_agendada',
                                   'en_negociacion','reservado','vendido','postergado','perdido')),
  asesor_id      int REFERENCES usuarios(id),
  vehiculo_id    int REFERENCES vehiculos(id),
  vehiculo_texto text,
  presupuesto    numeric(16,2),
  entrega_usado  boolean DEFAULT false,
  usado_detalle  text,
  tasacion       numeric(16,2),
  proxima_accion text,
  fecha_proxima  date,
  motivo_perdida text,
  observaciones  text,
  sucursal_id    int REFERENCES sucursales(id),
  creado_en      timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS leads_estado_idx ON leads(estado);

-- El seguimiento del lead: cada llamada, cada visita, cada mensaje.
-- Sin esto el pipeline miente, porque muestra en que etapa esta pero no que se hizo.
CREATE TABLE IF NOT EXISTS lead_interacciones (
  id         serial PRIMARY KEY,
  lead_id    int NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  tipo       text NOT NULL DEFAULT 'nota'
             CHECK (tipo IN ('nota','llamada','whatsapp','email','visita','test_drive','cotizacion','cambio_estado')),
  detalle    text,
  usuario_id int REFERENCES usuarios(id),
  fecha      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lead_inter_lead_idx ON lead_interacciones(lead_id, fecha DESC);

-- ----------------------------------------------------------------- ventas
CREATE TABLE IF NOT EXISTS ventas (
  id                 serial PRIMARY KEY,
  numero             int GENERATED ALWAYS AS IDENTITY,
  vehiculo_id        int NOT NULL REFERENCES vehiculos(id),
  cliente_id         int REFERENCES clientes(id),
  vendedor_id        int REFERENCES usuarios(id),
  inversor_id        int REFERENCES inversores(id),
  sucursal_id        int REFERENCES sucursales(id),
  lead_id            int REFERENCES leads(id),
  fecha              date NOT NULL DEFAULT current_date,
  estado             text NOT NULL DEFAULT 'reserva'
                     CHECK (estado IN ('reserva','en_proceso','completada','cancelada')),
  precio             numeric(16,2) NOT NULL DEFAULT 0,
  descuento          numeric(16,2) NOT NULL DEFAULT 0,
  sena               numeric(16,2) NOT NULL DEFAULT 0,
  comision           numeric(16,2) NOT NULL DEFAULT 0,
  permuta_vehiculo_id int REFERENCES vehiculos(id),
  permuta_valor      numeric(16,2) DEFAULT 0,
  facturado          text DEFAULT 'pendiente' CHECK (facturado IN ('si','no','pendiente','exento')),
  estado_tramite     text DEFAULT 'iniciado'
                     CHECK (estado_tramite IN ('iniciado','cert_08','presentado','inscripto','entregado')),
  fecha_entrega      date,
  observaciones      text,
  creado_en          timestamptz NOT NULL DEFAULT now()
);

-- Una venta mezcla medios de pago: efectivo + permuta + financiacion.
CREATE TABLE IF NOT EXISTS venta_pagos (
  id         serial PRIMARY KEY,
  venta_id   int NOT NULL REFERENCES ventas(id) ON DELETE CASCADE,
  medio      text NOT NULL CHECK (medio IN ('efectivo','transferencia','permuta','financiacion','cheque','tarjeta','mercadopago','otro')),
  monto      numeric(16,2) NOT NULL,
  moneda     text NOT NULL DEFAULT 'ARS' CHECK (moneda IN ('ARS','USD')),
  cotizacion numeric(12,2) DEFAULT 1,
  fecha      date NOT NULL DEFAULT current_date,
  referencia text
);

CREATE TABLE IF NOT EXISTS financiaciones (
  id            serial PRIMARY KEY,
  venta_id      int REFERENCES ventas(id) ON DELETE CASCADE,
  entidad       text NOT NULL,
  monto         numeric(16,2) NOT NULL,
  cuotas        int NOT NULL DEFAULT 1,
  tasa          numeric(6,2),
  primera_cuota date,
  estado        text NOT NULL DEFAULT 'en_tramite'
                CHECK (estado IN ('en_tramite','aprobada','acreditada','rechazada')),
  notas         text
);

-- -------------------------------------------------------------------- caja
CREATE TABLE IF NOT EXISTS caja_cuentas (
  id            serial PRIMARY KEY,
  nombre        text NOT NULL,
  tipo          text NOT NULL DEFAULT 'efectivo' CHECK (tipo IN ('efectivo','banco','billetera')),
  moneda        text NOT NULL DEFAULT 'ARS' CHECK (moneda IN ('ARS','USD')),
  saldo_inicial numeric(16,2) NOT NULL DEFAULT 0,
  activa        boolean NOT NULL DEFAULT true,
  posicion      int NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS caja_movimientos (
  id              serial PRIMARY KEY,
  fecha           date NOT NULL DEFAULT current_date,
  tipo            text NOT NULL CHECK (tipo IN ('ingreso','egreso','transferencia')),
  cuenta_id       int NOT NULL REFERENCES caja_cuentas(id),
  cuenta_destino_id int REFERENCES caja_cuentas(id),
  categoria       text,
  descripcion     text NOT NULL,
  contraparte     text,
  vehiculo_id     int REFERENCES vehiculos(id),
  venta_id        int REFERENCES ventas(id),
  costo_id        int REFERENCES vehiculo_costos(id) ON DELETE SET NULL,
  monto           numeric(16,2) NOT NULL,
  moneda          text NOT NULL DEFAULT 'ARS' CHECK (moneda IN ('ARS','USD')),
  cotizacion      numeric(12,2) NOT NULL DEFAULT 1,
  equivalente_ars numeric(16,2) NOT NULL DEFAULT 0,
  forma_pago      text,
  comprobante     text,
  usuario_id      int REFERENCES usuarios(id),
  creado_en       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mov_fecha_idx   ON caja_movimientos(fecha DESC);
CREATE INDEX IF NOT EXISTS mov_cuenta_idx  ON caja_movimientos(cuenta_id);
CREATE INDEX IF NOT EXISTS mov_vehiculo_idx ON caja_movimientos(vehiculo_id);

CREATE TABLE IF NOT EXISTS caja_cierres (
  id            serial PRIMARY KEY,
  fecha         date NOT NULL,
  cuenta_id     int NOT NULL REFERENCES caja_cuentas(id),
  saldo_inicial numeric(16,2) NOT NULL DEFAULT 0,
  saldo_teorico numeric(16,2) NOT NULL DEFAULT 0,
  arqueo        numeric(16,2),
  diferencia    numeric(16,2),
  responsable_id int REFERENCES usuarios(id),
  cerrado       boolean NOT NULL DEFAULT false,
  notas         text,
  UNIQUE (fecha, cuenta_id)
);

-- --------------------------------------------------- cobranzas y deudas
CREATE TABLE IF NOT EXISTS cobranzas (
  id          serial PRIMARY KEY,
  cliente_id  int REFERENCES clientes(id),
  venta_id    int REFERENCES ventas(id),
  concepto    text NOT NULL,
  vencimiento date NOT NULL,
  monto       numeric(16,2) NOT NULL,
  cobrado     numeric(16,2) NOT NULL DEFAULT 0,
  cuota       text,
  estado      text NOT NULL DEFAULT 'pendiente'
              CHECK (estado IN ('pendiente','cobrado','vencido','en_gestion','incobrable')),
  forma_cobro text,
  fecha_cobro date,
  observaciones text
);

CREATE TABLE IF NOT EXISTS deudas (
  id            serial PRIMARY KEY,
  acreedor      text NOT NULL,
  concepto      text,
  tipo          text DEFAULT 'proveedor',
  monto         numeric(16,2) NOT NULL,
  pagado        numeric(16,2) NOT NULL DEFAULT 0,
  vencimiento   date,
  cuotas_restantes int DEFAULT 1,
  estado        text NOT NULL DEFAULT 'pendiente'
                CHECK (estado IN ('pendiente','pagado','vencido','en_curso')),
  observaciones text
);

-- ---------------------------------------------------- postventa y gestion
CREATE TABLE IF NOT EXISTS postventa (
  id            serial PRIMARY KEY,
  venta_id      int NOT NULL REFERENCES ventas(id) ON DELETE CASCADE,
  contacto_30   date,
  resultado_30  text,
  contacto_90   date,
  resultado_90  text,
  nps           int,
  referido      boolean DEFAULT false,
  nombre_referido text,
  estado_referido text,
  observaciones text
);

CREATE TABLE IF NOT EXISTS presupuestos (
  id        serial PRIMARY KEY,
  categoria text NOT NULL,
  tipo      text NOT NULL CHECK (tipo IN ('ingreso','gasto')),
  anio      int NOT NULL,
  mes       int NOT NULL CHECK (mes BETWEEN 1 AND 12),
  monto     numeric(16,2) NOT NULL DEFAULT 0,
  UNIQUE (categoria, anio, mes)
);

CREATE TABLE IF NOT EXISTS cotizaciones (
  fecha date PRIMARY KEY,
  valor numeric(12,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS auditoria (
  id         serial PRIMARY KEY,
  usuario_id int REFERENCES usuarios(id),
  entidad    text NOT NULL,
  entidad_id int,
  accion     text NOT NULL,
  detalle    text,
  fecha      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auditoria_fecha_idx ON auditoria(fecha DESC);

-- ============================================================================
-- Ajustes posteriores. Van acá y no arriba para que correr este archivo sobre
-- una base que ya existe agregue lo que falte sin tocar lo que hay.
-- ============================================================================

-- Una permuta o un saldo pueden quedar pactados en dólares. Sin moneda, la
-- deuda del cliente se leía en pesos y el número no era el que se firmó.
ALTER TABLE cobranzas ADD COLUMN IF NOT EXISTS moneda text NOT NULL DEFAULT 'ARS';
ALTER TABLE cobranzas ADD COLUMN IF NOT EXISTS cotizacion numeric(12,2) NOT NULL DEFAULT 1;
DO $$ BEGIN
  ALTER TABLE cobranzas ADD CONSTRAINT cobranzas_moneda_ck CHECK (moneda IN ('ARS','USD'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------- publicación en la web
-- La web lee el stock de acá. Las unidades que ya existían nacen sin publicar
-- (pueden ser datos de prueba); las que se cargan de ahora en más, publicadas.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'vehiculos' AND column_name = 'publicado') THEN
    ALTER TABLE vehiculos ADD COLUMN publicado boolean NOT NULL DEFAULT false;
    ALTER TABLE vehiculos ALTER COLUMN publicado SET DEFAULT true;
  END IF;
END $$;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS destacado boolean NOT NULL DEFAULT false;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS carroceria text;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS motor text;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS puertas int;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS traccion text;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS equipamiento text;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS descripcion_web text;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS moneda_venta text NOT NULL DEFAULT 'ARS';
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS precio_oferta numeric(16,2);
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS mostrar_precio boolean NOT NULL DEFAULT true;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS acepta_permuta boolean NOT NULL DEFAULT true;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS acepta_financiacion boolean NOT NULL DEFAULT true;

-- Las fotos van en la base y no en disco: el contenedor no tiene volumen y un
-- redeploy las borraría. Llegan ya achicadas desde el navegador (~250 KB).
CREATE TABLE IF NOT EXISTS vehiculo_fotos (
  id          serial PRIMARY KEY,
  vehiculo_id int NOT NULL REFERENCES vehiculos(id) ON DELETE CASCADE,
  posicion    int NOT NULL DEFAULT 0,
  tipo        text NOT NULL DEFAULT 'image/jpeg',
  datos       bytea NOT NULL,
  ancho       int,
  alto        int,
  creado_en   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vehiculo_fotos_idx ON vehiculo_fotos(vehiculo_id, posicion);

-- ------------------------------------------------------- señas que vencen
ALTER TABLE ventas ADD COLUMN IF NOT EXISTS sena_vence date;
ALTER TABLE venta_pagos ADD COLUMN IF NOT EXISTS es_sena boolean NOT NULL DEFAULT false;
-- Qué cobro de la venta generó cada ingreso de caja: al quitar un cobro
-- cargado por error sale también de la caja, y no otro del mismo monto.
ALTER TABLE caja_movimientos ADD COLUMN IF NOT EXISTS venta_pago_id int REFERENCES venta_pagos(id) ON DELETE SET NULL;

-- ------------------------------------------------------------- postventa
-- El primer llamado es a los 7 días de la entrega. Los de 30 y 90 siguen.
ALTER TABLE postventa ADD COLUMN IF NOT EXISTS contacto_7 date;
ALTER TABLE postventa ADD COLUMN IF NOT EXISTS resultado_7 text;
ALTER TABLE postventa ADD COLUMN IF NOT EXISTS vtv_vence date;
-- Desde cuándo se cuentan los 7 días: el día que la venta se cerró, no el
-- de la reserva. Las que ya existían toman la fecha de la venta.
ALTER TABLE postventa ADD COLUMN IF NOT EXISTS entrega date;
UPDATE postventa p SET entrega = COALESCE(v.fecha_entrega, v.fecha)
  FROM ventas v WHERE v.id = p.venta_id AND p.entrega IS NULL;
ALTER TABLE postventa ALTER COLUMN entrega SET DEFAULT current_date;

-- ----------------------------------------------------------------- roles
-- referente: acceso acotado. reportes: mira los números y puede corregir datos.
DO $$ BEGIN
  ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS usuarios_rol_check;
  ALTER TABLE usuarios ADD CONSTRAINT usuarios_rol_check
    CHECK (rol IN ('dueno','gerente','vendedor','administrativo','taller','referente','reportes'));
END $$;

ALTER TABLE leads ADD COLUMN IF NOT EXISTS creado_por int REFERENCES usuarios(id);

-- ------------------------------------------------------------- Telegram
ALTER TABLE empresa ADD COLUMN IF NOT EXISTS telegram_chat text;

-- Cada aviso programado se manda una sola vez, aunque haya dos procesos.
CREATE TABLE IF NOT EXISTS avisos_enviados (
  clave      text PRIMARY KEY,
  enviado_en timestamptz NOT NULL DEFAULT now()
);

-- -------------------------------------------------------- solo promoción web
-- Un auto que se muestra en la web para atraer consultas (un 0 km a pedido,
-- uno ya vendido que sirve de muestra) sin ser stock: no suma unidades, ni
-- capital, ni días en playón. Las bases ya creadas tienen el CHECK viejo.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'vehiculos_estado_check'
                   AND pg_get_constraintdef(oid) LIKE '%promocion%') THEN
    ALTER TABLE vehiculos DROP CONSTRAINT IF EXISTS vehiculos_estado_check;
    ALTER TABLE vehiculos ADD CONSTRAINT vehiculos_estado_check
      CHECK (estado IN ('disponible','reservado','en_revision','en_taller','en_detailing','vendido','baja','promocion'));
  END IF;
END $$;

-- ------------------------------------------------------------ propuestas
-- La hoja con membrete que se le da o se le manda al cliente: una a tres
-- unidades con el precio que se le ofrece. El precio y la moneda se guardan
-- acá y no se leen del auto, porque se negocian. El token es el link que se
-- manda por WhatsApp: se puede ver sin entrar al sistema.
CREATE TABLE IF NOT EXISTS propuestas (
  id            serial PRIMARY KEY,
  token         text NOT NULL UNIQUE,
  lead_id       int NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  usuario_id    int REFERENCES usuarios(id),
  cliente       text NOT NULL,
  unidades      jsonb NOT NULL,          -- [{ vehiculo_id, precio, moneda }]
  usado_detalle text,
  usado_valor   numeric(16,2),
  usado_moneda  text NOT NULL DEFAULT 'ARS' CHECK (usado_moneda IN ('ARS','USD')),
  condiciones   text,
  validez_dias  int NOT NULL DEFAULT 7,
  creado_en     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS propuestas_lead_idx ON propuestas(lead_id);

-- ------------------------------------------- permuta como parte del pago
-- El usado tomado en permuta se guardaba en la venta pero no como pago, así
-- que su valor quedaba como saldo a cobrar. A las ventas que no lo tienen se
-- les agrega el renglón «Permuta» y se recalcula su saldo con la misma cuenta
-- del sistema (precio − descuento − lo pagado). Una sola sentencia: lo que ya
-- tiene su renglón no se vuelve a tocar.
WITH faltan AS (
  SELECT v.id, v.permuta_valor, v.fecha,
         trim(concat_ws(' ', x.marca, x.modelo, x.anio, upper(x.dominio))) AS ref
  FROM ventas v LEFT JOIN vehiculos x ON x.id = v.permuta_vehiculo_id
  WHERE COALESCE(v.permuta_valor, 0) > 0
    AND NOT EXISTS (SELECT 1 FROM venta_pagos p WHERE p.venta_id = v.id AND p.medio = 'permuta')
), nuevos AS (
  INSERT INTO venta_pagos (venta_id, medio, monto, moneda, cotizacion, fecha, referencia, es_sena)
  SELECT id, 'permuta', permuta_valor, 'ARS', 1, fecha, NULLIF(ref, ''), false FROM faltan
  RETURNING venta_id, monto
), s AS (
  -- Los pagos que ya estaban más el renglón recién agregado (que esta misma
  -- sentencia todavía no ve en la tabla).
  SELECT v.id AS venta_id,
         v.precio - v.descuento - n.monto
           - COALESCE((SELECT SUM(p.monto * CASE WHEN p.moneda = 'USD' THEN COALESCE(p.cotizacion, 1) ELSE 1 END)
                       FROM venta_pagos p WHERE p.venta_id = v.id), 0) AS falta
  FROM nuevos n JOIN ventas v ON v.id = n.venta_id
), nuevo_monto AS (
  SELECT c.id, GREATEST(c.cobrado, round(c.cobrado + CASE WHEN c.moneda = 'USD'
           THEN s.falta / NULLIF(c.cotizacion, 0) ELSE s.falta END)) AS monto, c.cobrado
  FROM cobranzas c JOIN s ON s.venta_id = c.venta_id
  WHERE c.id = (SELECT max(id) FROM cobranzas WHERE venta_id = s.venta_id)
)
UPDATE cobranzas c SET
  monto = m.monto,
  estado = CASE WHEN m.monto - m.cobrado <= 0.5 THEN 'cobrado' ELSE c.estado END
FROM nuevo_monto m WHERE m.id = c.id;

-- ------------------------------------------------- numeración del boleto
-- El boleto lleva su propio número, que sigue la numeración que la agencia
-- ya venía usando en papel. No es el id de la venta: ese no se puede mover.
-- empresa.boleto_proximo es el contador; cada venta nueva toma uno.
ALTER TABLE ventas ADD COLUMN IF NOT EXISTS nro_boleto int;
ALTER TABLE empresa ADD COLUMN IF NOT EXISTS boleto_proximo int;
UPDATE ventas v SET nro_boleto = n.nro
  FROM (SELECT id, row_number() OVER (ORDER BY id)::int AS nro FROM ventas) n
  WHERE n.id = v.id AND NOT EXISTS (SELECT 1 FROM ventas WHERE nro_boleto IS NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS ventas_nro_boleto_idx ON ventas(nro_boleto);
INSERT INTO empresa (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
UPDATE empresa SET boleto_proximo = (SELECT COALESCE(max(nro_boleto), 0) + 1 FROM ventas)
  WHERE id = 1 AND boleto_proximo IS NULL;

-- ------------------------------------------------- asistente de Telegram
-- El equipo le manda audios al bot y un agente los resuelve contra el sistema.
-- Cada usuario vincula su Telegram desde «Mi cuenta»: el asistente actúa con
-- ese usuario y sus permisos.
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS telegram_id bigint;
CREATE UNIQUE INDEX IF NOT EXISTS usuarios_telegram_idx ON usuarios(telegram_id) WHERE telegram_id IS NOT NULL;

-- El código de un solo uso que se le manda al bot para vincularse.
CREATE TABLE IF NOT EXISTS bot_vinculos (
  codigo     text PRIMARY KEY,
  usuario_id int NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  vence      timestamptz NOT NULL
);

-- Telegram reintenta lo que no le contestaron: cada mensaje se atiende una vez.
CREATE TABLE IF NOT EXISTS bot_updates (
  update_id   bigint PRIMARY KEY,
  recibido_en timestamptz NOT NULL DEFAULT now()
);

-- La charla en curso de cada persona en cada chat, para poder repreguntar.
-- Dura media hora sin movimiento; no es un historial.
CREATE TABLE IF NOT EXISTS bot_conversaciones (
  chat_id        bigint NOT NULL,
  telegram_id    bigint NOT NULL,
  mensajes       text NOT NULL,
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, telegram_id)
);

-- Los cambios que el asistente preparó y esperan el botón Confirmar. Nada se
-- guarda en el sistema hasta que la misma persona lo confirma.
CREATE TABLE IF NOT EXISTS bot_pendientes (
  id          serial PRIMARY KEY,
  chat_id     bigint NOT NULL,
  telegram_id bigint NOT NULL,
  usuario_id  int NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  acciones    jsonb NOT NULL,          -- [{ tipo, datos, resumen }]
  texto       text NOT NULL,           -- el mensaje que se mandó, para reescribirlo al resolver
  mensaje_id  bigint,
  estado      text NOT NULL DEFAULT 'pendiente'
              CHECK (estado IN ('pendiente','confirmada','cancelada','vencida')),
  creado_en   timestamptz NOT NULL DEFAULT now(),
  resuelto_en timestamptz
);
CREATE INDEX IF NOT EXISTS bot_pendientes_chat_idx ON bot_pendientes(chat_id, telegram_id) WHERE estado = 'pendiente';

-- ------------------------------------------------- cuenta de caja por defecto
-- La cuenta que viene elegida al cobrar o pagar. Se cambia desde Caja →
-- Cuentas. La primera vez queda la de efectivo en pesos: sin esto salía la
-- primera por orden alfabético y los cobros en efectivo iban a otra cuenta.
ALTER TABLE caja_cuentas ADD COLUMN IF NOT EXISTS principal boolean NOT NULL DEFAULT false;
UPDATE caja_cuentas SET principal = true
  WHERE id = (SELECT id FROM caja_cuentas
              WHERE activa AND moneda = 'ARS'
              ORDER BY (nombre ILIKE '%efectivo%') DESC, (tipo = 'efectivo') DESC, posicion, id LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM caja_cuentas WHERE principal);

-- ------------------------------------------------- la plata de los inversores
-- Lo que pone un inversor y lo que se le paga pasa por la caja y queda en su
-- cuenta con una sola carga. No es ingreso ni gasto del negocio: es plata de
-- él, que entra y sale.
ALTER TABLE caja_movimientos ADD COLUMN IF NOT EXISTS inversor_id int REFERENCES inversores(id);
ALTER TABLE inversor_movimientos ADD COLUMN IF NOT EXISTS caja_movimiento_id int
  REFERENCES caja_movimientos(id) ON DELETE CASCADE;
-- Qué parte de la ganancia de sus autos se lleva el inversor (50 = a medias).
-- Esa parte no es ganancia de la agencia.
ALTER TABLE inversores ADD COLUMN IF NOT EXISTS participacion numeric(5,2) NOT NULL DEFAULT 0;

-- ------------------------------------------------------- boleto de compra
-- Cuando la agencia le compra el auto a un particular, el titular es el
-- vendedor del boleto: hacen falta su domicilio y su teléfono, que el mandato
-- de consignación también imprime.
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS titular_direccion text;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS titular_localidad text;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS titular_telefono text;

-- ============================================================================
-- Vista: costo real y margen por unidad. Una sola fuente de verdad.
-- La compra NO es un gasto del mes: es el valor de toma de la unidad.
-- ============================================================================
-- Se tira y se vuelve a crear: usa v.* y Postgres no deja sumar columnas
-- en el medio de una vista con CREATE OR REPLACE.
DROP VIEW IF EXISTS v_vehiculos;
CREATE OR REPLACE VIEW v_vehiculos AS
SELECT
  v.*,
  s.nombre AS sucursal,
  i.nombre AS inversor,
  COALESCE(c.total_costos, 0)                                   AS costos,
  v.valor_compra + COALESCE(c.total_costos, 0)                  AS costo_total,
  v.precio_venta - (v.valor_compra + COALESCE(c.total_costos,0)) AS margen,
  CASE WHEN (v.valor_compra + COALESCE(c.total_costos,0)) > 0
       THEN round(((v.precio_venta - (v.valor_compra + COALESCE(c.total_costos,0)))
            / (v.valor_compra + COALESCE(c.total_costos,0)) * 100)::numeric, 2)
       ELSE 0 END                                               AS margen_pct,
  (current_date - v.fecha_ingreso)                              AS dias_stock,
  CASE
    WHEN v.estado IN ('vendido','baja','promocion') THEN NULL
    WHEN (current_date - v.fecha_ingreso) > 90 THEN 'rojo'
    WHEN (current_date - v.fecha_ingreso) > 60 THEN 'naranja'
    WHEN (current_date - v.fecha_ingreso) > 30 THEN 'amarillo'
    ELSE 'verde'
  END                                                           AS alerta,

  -- De quién es la unidad. Cambia qué significa la plata que deja al venderse.
  -- Un inversor de tipo 'propio' es la agencia misma: se usa para separar la
  -- plata de la casa de la de terceros, no para decir que el auto es ajeno.
  CASE
    WHEN v.tipo_adquisicion = 'consignacion'            THEN 'consignacion'
    WHEN v.inversor_id IS NOT NULL AND i.tipo = 'externo' THEN 'inversor'
    ELSE 'propia'
  END                                                           AS propiedad,

  -- Capital de la agencia parado en esta unidad.
  -- En consignación el auto no se compró: lo único puesto es la preparación.
  -- Sumar el valor de toma ahí infla el capital inmovilizado con plata que
  -- nunca salió de la caja.
  CASE WHEN v.tipo_adquisicion = 'consignacion'
       THEN COALESCE(c.total_costos, 0)
       ELSE v.valor_compra + COALESCE(c.total_costos, 0)
  END                                                           AS capital
FROM vehiculos v
LEFT JOIN sucursales s ON s.id = v.sucursal_id
LEFT JOIN inversores i ON i.id = v.inversor_id
LEFT JOIN (
  SELECT vehiculo_id, SUM(monto) AS total_costos
  FROM vehiculo_costos GROUP BY vehiculo_id
) c ON c.vehiculo_id = v.id;

-- Saldo por cuenta: movimientos + transferencias recibidas.
CREATE OR REPLACE VIEW v_saldos AS
SELECT
  cu.id, cu.nombre, cu.tipo, cu.moneda,
  cu.saldo_inicial
    + COALESCE(SUM(CASE
        WHEN m.cuenta_id = cu.id AND m.tipo = 'ingreso' THEN m.monto
        WHEN m.cuenta_id = cu.id AND m.tipo IN ('egreso','transferencia') THEN -m.monto
        ELSE 0 END), 0)
    + COALESCE((SELECT SUM(CASE WHEN cu.moneda = 'USD' THEN t.monto ELSE t.equivalente_ars END)
                FROM caja_movimientos t
                WHERE t.cuenta_destino_id = cu.id AND t.tipo = 'transferencia'), 0)
  AS saldo
FROM caja_cuentas cu
LEFT JOIN caja_movimientos m ON m.cuenta_id = cu.id
GROUP BY cu.id, cu.nombre, cu.tipo, cu.moneda, cu.saldo_inicial;
