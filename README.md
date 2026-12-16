# NorteGamer · Plataforma de servicio técnico y tienda

Sistema web para administrar el **circuito completo de una reparación**: desde que el cliente pide el
servicio hasta que recibe su computadora y se cierra el ticket. Incluye portal del cliente, panel de
administración, panel técnico y panel comercial (dos vendedores independientes).

**Etapa 2:** tienda online integrada (componentes nuevos, usados y reacondicionados, PC armadas y
productos en consignación), inventario por unidad, ventas, consultas y reportes. Ver [docs/TIENDA.md](docs/TIENDA.md).

> Marca: **NorteGamer** (configurable con la variable `BRAND_NAME` del archivo `.env`).

## Requisitos

- Node.js 20 o superior (probado con Node 22).
- Base de datos: **PostgreSQL 13+** (recomendado para producción) o **SQLite** (incluido; ideal para demo y desarrollo).

## Instalación y ejecución

```bash
npm install
```

```bash
cp .env.example .env
```

Editá `.env` (como mínimo `SESSION_SECRET` en producción; para el botón de WhatsApp de la tienda, `BRAND_WHATSAPP` con código de país, p. ej. `5491112345678`). Luego:

```bash
npm run migrate
```

Datos de demostración (opcional, solo para probar):

```bash
npm run seed:demo
```

```bash
npm start
```

Abrí `http://localhost:3000`. Para desarrollo con recarga automática: `npm run dev`.

### Usuarios

- **Demo** (`npm run seed:demo`): `admin.demo`, `tecnico.demo`, `vendedor1.demo`, `vendedor2.demo`, contraseña = `DEMO_PASSWORD` (por defecto `Demo1234!`). El script imprime además 4 tickets demo, 2 consignaciones y 2 ventas de la tienda con su código de acceso para probar el portal. Todo lo demo lleva "[DEMO]" y fotos que dicen "FOTO DEMO". Si ya tenías la demo de la etapa 1, volver a ejecutarlo agrega solo la tienda.
- **Producción**: crear el primer administrador real y, desde el panel *Usuarios*, el resto del equipo:

```bash
ADMIN_USERNAME=usuario ADMIN_PASSWORD='ClaveSegura2026' ADMIN_NAME='Nombre Apellido' npm run create-admin
```

### Publicar en internet

Ver [docs/DEPLOY.md](docs/DEPLOY.md) (Render, con `render.yaml` incluido).

### Usar PostgreSQL

En `.env`: `DB_CLIENT=pg` y `DATABASE_URL=postgres://usuario:clave@host:5432/servicio_tecnico`, luego `npm run migrate`.

## Pruebas

```bash
npm test
```

- `test/circuit.test.js`: **prueba obligatoria del circuito** (PC Gamer, limpieza y mantenimiento) de punta a punta por HTTP, con los distintos usuarios.
- `test/permissions.test.js`: roles, alcance de datos (cada usuario solo ve lo suyo), CSRF, archivos, códigos de acceso.
- `test/shop.test.js`: **pruebas obligatorias de la tienda**: placa de video en consignación de punta a punta (recepción → condiciones → publicación → consulta → venta → pago → stock → comisión → liquidación y comprobante), PC armada publicada y vendida, doble venta, permisos y portal.

Para correrlas contra PostgreSQL (base vacía dedicada a pruebas):

```bash
TEST_DB_CLIENT=pg TEST_DATABASE_URL=postgres://postgres@localhost:5432/st_test npm test
```

## Rutas principales

| Área | URL |
|---|---|
| Sitio público y servicios | `/` |
| Solicitar presupuesto | `/solicitar` |
| Seguimiento del cliente (ticket + código) | `/seguimiento` → `/mi-ticket` |
| Acceso del personal | `/acceso` |
| Panel de administración | `/admin` |
| Panel técnico | `/tecnico` |
| Panel comercial | `/comercial` |
| Ficha de ticket (según rol) | `/panel/tickets/:id` |
| Tienda pública | `/tienda` |
| Seguimiento de consignación o compra (`CS-…` / `VT-…` + código) | `/seguimiento` → `/mi-operacion` |
| Panel de tienda: inventario, consignaciones, ventas, consultas, compras, movimientos, reportes | `/inventario` |

## Documentación

- [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) — arquitectura, modelo de datos, seguridad.
- [docs/CIRCUITO.md](docs/CIRCUITO.md) — estados, reglas del circuito y permisos por rol.
- [docs/DECISIONES.md](docs/DECISIONES.md) — decisiones técnicas y su justificación.
- [docs/Guia-de-uso-NorteGamer.pdf](docs/Guia-de-uso-NorteGamer.pdf) — guía de uso paso a paso para administrador, técnico y vendedores (con capturas).
- [docs/DEPLOY.md](docs/DEPLOY.md) — cómo publicarlo en internet (Render).
- [docs/AVISOS.md](docs/AVISOS.md) — avisos al celular del cliente por cada movimiento (WhatsApp, push del portal y email).
- [docs/TIENDA.md](docs/TIENDA.md) — tienda, inventario, consignaciones, PC armadas, ventas, reportes y permisos.
- [docs/ROADMAP.md](docs/ROADMAP.md) — integraciones pendientes y próximas etapas.
