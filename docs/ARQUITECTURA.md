# Arquitectura

## Visión general

Monolito modular en **Node.js + Express**, con páginas renderizadas en el servidor (**EJS**) y JavaScript
mínimo de mejora progresiva. Persistencia con **Knex** (migraciones portables PostgreSQL/SQLite).

```
Navegador (celular / PC)
   │  HTML + CSS propio + JS liviano (pestañas, filas dinámicas, panel de firma)
   ▼
Express ── helmet (CSP) · sesiones en BD · CSRF · rate limit · roles/permisos
   │
   ├─ routes/        HTTP: public, portal (cliente), auth, staff (ticket), admin, tech, sales, shop (tienda pública), inventory (panel de tienda)
   ├─ services/      Reglas de negocio (una transacción por operación)
   │    tickets · quotes · reception · technical · billing · clients · users · documents · files
   │    workflow.js  ← máquina de estados + reglas (guards) + historial
   │    shop/        core · products · consignments · events · builds · sales · inquiries · catalog · reports · documents
   ├─ lib/           pdf · storage · notifier · audit · access (permisos) · security · format · catalog
   └─ db/            knex + migraciones + sesión
          │
          ├─ PostgreSQL / SQLite
          └─ storage/ (archivos fuera de la carpeta pública; driver intercambiable)
```

### Estructura del código

```
src/
  app.js, server.js, config.js
  db/            knexconfig.js, knex.js, migrations/
  lib/           access.js (permisos) · audit.js · catalog.js · errors.js · format.js · http.js
                 notifier.js · pdf.js · security.js · sessionStore.js · storage.js · validation.js
  middleware/    auth.js · csrf.js · upload.js
  services/      tickets · quotes · reception · technical · billing · clients · users · documents · files · workflow
                 shop/ (tienda, inventario, consignaciones, PC armadas, ventas, consultas, reportes, comprobantes)
  routes/        public · portal · auth · staff · admin · tech · sales · shop · inventory
  views/         layouts, partials, public, portal, staff, admin, tech, sales
  public/        css/app.css · js/app.js · js/signature.js · img/
scripts/         migrate · seed-demo · create-admin
test/            circuit.test.js · permissions.test.js · shop.test.js
```

## Modelo de datos

Todo cuelga del **ticket** (`tickets.id`). Importes en **centavos** (enteros). Fechas en UTC; se muestran
en hora de Argentina.

| Tabla | Propósito | Relación |
|---|---|---|
| `users` | Personal: admin, técnico, comercial | — |
| `clients` | Clientes; `captured_by_user_id` = vendedor que lo captó | users |
| `tickets` | Número `PC-AAAA-NNNN`, estado, código de acceso (hash), vendedor, técnico | clients, users |
| `ticket_sequences` | Correlativo anual concurrente-seguro | — |
| `equipment` | Equipo del ticket + estado físico (checklist) | tickets 1:1 |
| `components` | Inventario: componentes y accesorios (recepción) y verificados (diagnóstico) | tickets, equipment |
| `attachments` | Fotos e informes (hash SHA-256, etapa, visibilidad para el cliente) | tickets |
| `quotes` / `quote_items` | Presupuestos versionados y sus ítems | tickets |
| `authorizations` | Decisiones del cliente: presupuesto y trabajos adicionales | tickets, quotes, documents |
| `documents` | Documentos versionados: snapshot JSON inmutable + hash | tickets |
| `signatures` | Firma electrónica: nombre, DNI, trazo, IP, dispositivo, versión y hash firmados | documents |
| `diagnoses` | Diagnósticos técnicos | tickets |
| `work_orders` | Orden de trabajo (1 por ticket) con alcance autorizado | tickets |
| `work_tasks` | Tareas y minutos trabajados | work_orders |
| `parts_used` | Repuestos utilizados | tickets |
| `quality_checks` | Control de calidad (checklist, temperaturas, resultado) | tickets |
| `payments` | Pagos (anulables con motivo, nunca borrados) | tickets |
| `deliveries` | Movimientos físicos: retiro/ingreso y entrega | tickets |
| `status_history` | Línea de tiempo: fecha/hora, estado, responsable, observación, visibilidad | tickets |
| `audit_log` | Auditoría de toda operación (actor, IP, detalle) | — |
| `sales`, `followups` | Panel comercial: ventas y seguimientos | users, clients, tickets |
| `notifications` | Cola de avisos (email hoy; WhatsApp en el futuro) | tickets |
| `sessions` | Sesiones de usuario | — |

## Documentos y firma electrónica

1. Cada documento (presupuesto, autorización adicional, acta de recepción, orden de trabajo, informe
   técnico, acta de devolución) se guarda como **snapshot JSON canónico** + **SHA-256** + **versión**
   (`PC-2026-0001-AR-v1`).
2. El PDF se genera siempre desde ese snapshot (lo que se ve es exactamente lo firmado).
3. La firma registra nombre, DNI/CUIT, declaración aceptada, trazo (actas), fecha/hora, IP, navegador,
   canal (portal o presencial, con el usuario que la capturó), **versión y hash** del documento.
4. Un documento firmado es inmutable. Si se re-emite antes de firmarse, el anterior queda **anulado**.

Es una **firma electrónica** (Ley 25.506, art. 5). Los documentos lo indican expresamente y **no se
presenta como firma digital certificada**.

## Seguridad y protección de datos

- Contraseñas y códigos de acceso con **bcrypt**; códigos de 10 caracteres sin ambigüedades, mostrados una sola vez (regenerables por admin).
- Sesiones en BD, cookie `httpOnly` + `SameSite=Lax` (+ `Secure` en producción), regeneración al iniciar sesión, expiración (8 h personal, 2 h cliente).
- **CSRF** con token sincronizado en todo POST (incluidos multipart).
- **Rate limiting** en login, portal y formulario público; honeypot anti-spam.
- **CSP estricta** (sin scripts inline), `X-Frame-Options`, `nosniff` (helmet).
- **Validación** de entrada con zod; consultas parametrizadas (Knex).
- **Archivos**: tipo detectado por contenido (no por extensión); imágenes re-codificadas con sharp (elimina EXIF/GPS); archivos fuera de la carpeta pública, servidos solo tras verificar permisos; HTML/TXT se descargan como adjunto con CSP `sandbox`.
- **Permisos** centralizados en `lib/access.js` y **alcance**: técnico → solo tickets asignados; comercial → solo sus clientes/tickets; cliente → solo su ticket. Los técnicos no ven datos de contacto del cliente.
- **Auditoría** de toda operación (incluye intentos de acceso fallidos).
- Consentimiento de tratamiento de datos registrado (Ley 25.326).

## Despliegue sugerido

- Node detrás de un proxy inverso con HTTPS (nginx, Caddy o PaaS como Render/Railway/Fly). Poner `TRUST_PROXY=1`.
- PostgreSQL gestionado; backups diarios de la base y de `storage/`.
- `NODE_ENV=production`, `SESSION_SECRET` aleatorio de ≥32 caracteres, `BCRYPT_ROUNDS=12`.
- En plataformas con disco efímero, montar un volumen persistente para `STORAGE_DIR` (o implementar el driver S3, ver ROADMAP).

## Etapa 2: tablas de la tienda

Migración `20261215000001_tienda_inventario_consignaciones.js` (reversible):

| Tabla | Para qué |
|---|---|
| `sequences` | Numeradores (`GPU-0001`, `CS-2026-0001`, `VT-…`, `LQ-…`) sin duplicados |
| `products` | Cada producto o unidad: categoría, marca, modelo, serie, estado, propiedad, procedencia, stock, costo, precio, ubicación, estado de publicación |
| `product_photos` · `product_tests` | Fotos (re-codificadas) y pruebas técnicas registradas |
| `inventory_movements` | Toda variación de stock con el stock resultante |
| `purchases` | Compras a proveedores |
| `consignments` · `consignment_events` · `consignment_settlements` | Acuerdo con el propietario, historial y liquidación |
| `pc_builds` · `pc_build_parts` | Costos y componentes de PC armadas |
| `inquiries` | Consultas web, WhatsApp, teléfono y mostrador |
| `shop_sales` · `shop_sale_items` · `shop_payments` | Ventas, renglones (con costo y reparto congelados) y pagos |
| `shop_documents` | Comprobantes de recepción, liquidación y venta (snapshot + hash + versión) |
