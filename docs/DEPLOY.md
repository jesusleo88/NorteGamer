# Publicar NorteGamer en internet (Render)

El repositorio incluye `render.yaml`, que le dice a Render qué crear: el servidor web y una base PostgreSQL.
Las fotos, firmas y documentos se guardan en la base (`STORAGE_DRIVER=db`), así no se pierden cuando el servidor se reinicia.

## Pasos

1. Entrá a https://render.com y registrate con **"Sign in with GitHub"** (usá la cuenta dueña del repositorio `NorteGamer`).
2. Arriba a la derecha: **New → Blueprint**.
3. Elegí el repositorio **NorteGamer** (si no aparece, "Configure account" y dale acceso a ese repositorio).
4. Render lee `render.yaml` y te pide completar estas variables:
   - `ADMIN_USERNAME`: el usuario del administrador (ej. `leandro`).
   - `ADMIN_PASSWORD`: una contraseña fuerte (mínimo 10 caracteres, con letras y números). **Escribila solo ahí, nunca en un chat.**
   - `ADMIN_NAME`: tu nombre.
   - `BRAND_WHATSAPP` (opcional): número con código de país, sin + ni espacios, ej. `5491112345678`. Si lo dejás vacío, no se muestra el botón de WhatsApp.
5. **Apply / Deploy Blueprint**. La primera vez tarda unos minutos.
6. Cuando diga **Live**, abrí la dirección que muestra Render (algo como `https://nortegamer.onrender.com`).
   - Tienda: `/tienda` · Personal: `/acceso` con el usuario y contraseña del paso 4.
7. Desde *Usuarios* creá al técnico y a los vendedores. Después, en Render → servicio → *Environment*, podés borrar `ADMIN_PASSWORD` (el administrador ya quedó creado).

**Avisos al celular de los clientes:** el push del portal funciona solo. Para WhatsApp, seguí [AVISOS.md](AVISOS.md).

Cada vez que se suba un cambio a la rama `main` de GitHub, Render vuelve a publicar solo.

## Importante sobre el plan gratuito

Sirve para **probar y mostrar**, no para operar con clientes reales:

- El servidor se "duerme" tras unos 15 minutos sin visitas; la siguiente visita tarda cerca de un minuto en responder.
- La base de datos gratuita de Render **vence a los 30 días** y se borra si no se pasa a un plan pago.

Para usarla en serio: en Render, pasar el servicio web y la base a un plan pago (unos pocos dólares por mes cada uno; consultá los precios actuales en render.com) y conectar un dominio propio (Settings → Custom Domains).

## Datos

La versión online arranca **vacía**: los datos de demostración no se cargan en producción, para no mezclarlos con datos reales.
Cargá productos, clientes y usuarios reales desde el panel.
