# [NOMBRE DE MARCA] · Plataforma de servicio técnico — Etapa 1

Sistema web para administrar el **circuito completo de una reparación**: desde que el cliente pide el
servicio hasta que recibe su computadora y se cierra el ticket. Incluye portal del cliente, panel de
administración, panel técnico y panel comercial (dos vendedores independientes).

> El nombre comercial es provisorio: se cambia con la variable `BRAND_NAME` del archivo `.env`.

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

Editá `.env` (como mínimo `SESSION_SECRET` en producción). Luego:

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

- **Demo** (`npm run seed:demo`): `admin.demo`, `tecnico.demo`, `vendedor1.demo`, `vendedor2.demo`, contraseña = `DEMO_PASSWORD` (por defecto `Demo1234!`). El script imprime además 4 tickets demo con su código de acceso para probar el portal.
- **Producción**: crear el primer administrador real y, desde el panel *Usuarios*, el resto del equipo:

```bash
ADMIN_USERNAME=usuario ADMIN_PASSWORD='ClaveSegura2026' ADMIN_NAME='Nombre Apellido' npm run create-admin
```

### Usar PostgreSQL

En `.env`: `DB_CLIENT=pg` y `DATABASE_URL=postgres://usuario:clave@host:5432/servicio_tecnico`, luego `npm run migrate`.

## Pruebas

```bash
npm test
```

- `test/circuit.test.js`: **prueba obligatoria del circuito** (PC Gamer, limpieza y mantenimiento) de punta a punta por HTTP, con los distintos usuarios.
- `test/permissions.test.js`: roles, alcance de datos (cada usuario solo ve lo suyo), CSRF, archivos, códigos de acceso.

Para correrlas contra PostgreSQL (base vacía dedicada a pruebas):

```bash
TEST_DB_CLIENT=pg TEST_DATABASE_URL=postgres://postgres@localhost:5432/st_test node --test test/circuit.test.js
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

## Documentación

- [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) — arquitectura, modelo de datos, seguridad.
- [docs/CIRCUITO.md](docs/CIRCUITO.md) — estados, reglas del circuito y permisos por rol.
- [docs/DECISIONES.md](docs/DECISIONES.md) — decisiones técnicas y su justificación.
- [docs/ROADMAP.md](docs/ROADMAP.md) — integraciones pendientes y próximas etapas.
