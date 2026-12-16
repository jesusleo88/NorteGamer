# Avisos al celular del cliente

Cada vez que algo cambia en un ticket y es visible para el cliente, el sistema le manda un aviso.
Eso incluye la solicitud registrada, el **presupuesto enviado** (y cada nueva versión), el ingreso del equipo,
el diagnóstico, una autorización pendiente, las tareas, el control de calidad, "listo para entregar",
los pagos, la entrega, el cierre y las observaciones marcadas como visibles.

Las notas internas (sin "visible para el cliente") **no** se avisan.
Tampoco se avisa la asignación del técnico ni los archivos que sube el propio cliente.

Todo queda registrado en **Administración → Notificaciones**: canal, destinatario, mensaje, estado (enviado / error / registrado) y el motivo del error.
Arriba de esa pantalla se ve qué canales están activos.

## Canales

| Canal | Costo | Qué necesita | Cómo le llega al cliente |
|---|---|---|---|
| **WhatsApp** (API oficial de Meta) | Meta cobra por mensaje de plantilla (consultá la tabla de precios de Meta para Argentina) | Cuenta de WhatsApp Business Platform y una plantilla aprobada | Mensaje de WhatsApp al teléfono que cargó en la solicitud |
| **Push del portal** | Gratis | Nada: ya funciona | Notificación en el celular, si el cliente tocó **Activar avisos** en su portal |
| **Email** | Según el proveedor SMTP | `NOTIFY_DRIVER=smtp` + datos SMTP | Correo |

Se usan **todos los canales que estén disponibles a la vez**.
Si no hay ninguno, el aviso queda solo registrado.
Los tickets **DEMO** nunca envían mensajes reales: quedan registrados con la nota "Ticket DEMO: no se envía".

## 1. Push del portal (gratis, ya activo)

1. El cliente entra a `/seguimiento` con su ticket y código.
2. Arriba ve la tarjeta **"Avisos en tu celular"** y toca **Activar avisos**.
3. El celular pide permiso, el cliente acepta y listo.
   Desde ese momento recibe una notificación por cada novedad, aunque tenga el navegador cerrado.
   Al tocarla se abre el portal.

Compatibilidad:

- **Android**: Chrome, Edge, Firefox y Samsung Internet funcionan directo.
- **iPhone (iOS 16.4 o posterior)**: Apple solo permite avisos web si el sitio se agregó a la pantalla de inicio.
  La tarjeta se lo explica al cliente: *Compartir → Agregar a inicio*, abrir el ícono y activar los avisos desde ahí.

Las claves de cifrado (VAPID) se generan solas la primera vez y se guardan en la base.
Si preferís fijarlas, definí `VAPID_PUBLIC_KEY` y `VAPID_PRIVATE_KEY`.
Se generan con `npx web-push generate-vapid-keys`.
Si cambian, los clientes tienen que volver a activar los avisos.

## 2. WhatsApp (recomendado para clientes que no entran al portal)

Se usa la **WhatsApp Business Platform (Cloud API)** de Meta.
No se puede mandar mensajes automáticos desde la app común de WhatsApp.

### Paso a paso

1. Entrá a **developers.facebook.com** con tu cuenta de Facebook.
   Ir a *Mis apps → Crear app → Empresa* (Business) y asociarla a tu portfolio comercial (Business Manager) de NorteGamer.
2. Dentro de la app, agregá el producto **WhatsApp** y seguí el asistente de configuración.
   Meta te da un número de prueba para ensayar.
3. **Agregá tu número real** en *WhatsApp → Configuración de la API → Agregar número de teléfono*.
   - Conviene un número dedicado a avisos.
   - Si ese número ya está en la app de WhatsApp, Meta puede pedirte darlo de baja de la app; revisá las opciones que te ofrece el asistente.
   - Verificá tu empresa en el Business Manager para poder enviar a cualquier cliente.
4. **Creá la plantilla** en *WhatsApp Manager → Plantillas de mensajes → Crear plantilla*:
   - Categoría: **Utilidad** (Utility).
   - Nombre: `novedad_ticket`.
   - Idioma: **Español (ARG)** (código `es_AR`).
   - Cuerpo, copialo tal cual y cambiá la dirección si usás un dominio propio:

     ```
     Hola {{1}}, hay novedades en tu ticket {{2}}: {{3}} Podés ver el detalle en https://nortegamer.onrender.com/seguimiento
     ```

   - Ejemplos que pide Meta: `{{1}}` = `Lucía` · `{{2}}` = `PC-2026-0001` · `{{3}}` = `Ya tenés el presupuesto. Ingresá para aceptarlo o rechazarlo.`
   - Enviala a revisión. Suele aprobarse en minutos u horas.
5. **Token permanente**. El token de la página de la API vence en 24 h, así que hay que crear uno fijo:
   1. Ir a *Business Manager → Configuración del negocio → Usuarios del sistema*.
   2. Crear un usuario del sistema con rol *Administrador*.
   3. Asignarle la app y la cuenta de WhatsApp.
   4. Tocar *Generar token* con los permisos `whatsapp_business_messaging` y `whatsapp_business_management`.
6. Copiá el **Identificador del número de teléfono** (*Phone number ID*). Está en *WhatsApp → Configuración de la API*.
7. En **Render → servicio nortegamer → Environment**, agregá:

   | Variable | Valor |
   |---|---|
   | `WHATSAPP_TOKEN` | el token permanente del paso 5. **Pegalo solo ahí, nunca en un chat ni en GitHub.** |
   | `WHATSAPP_PHONE_NUMBER_ID` | el identificador del paso 6 |
   | `WHATSAPP_TEMPLATE` | `novedad_ticket` (es el valor por defecto; cambialo solo si usaste otro nombre) |
   | `WHATSAPP_TEMPLATE_LANG` | `es_AR` (por defecto) |

   Guardá. Render reinicia el servicio solo.
8. Probalo:
   1. Cargá un ticket de prueba con tu propio celular.
   2. Mandale un presupuesto.
   3. Mirá *Administración → Notificaciones*: el canal WhatsApp tiene que decir **enviado**.
   4. Si dice **error**, el motivo aparece debajo del mensaje (token vencido, plantilla no aprobada, número inválido, etc.).

### Teléfonos

El sistema convierte el teléfono que cargó el cliente al formato internacional que pide WhatsApp.
Por ejemplo, `011 15 5555-1234` → `5491155551234` y `(351) 15 512-3456` → `5493515123456`.
Si el número no se puede interpretar, el aviso queda con error "Teléfono inválido para WhatsApp".
En ese caso hay que corregir el teléfono en la ficha del cliente.
Para otro país, cambiá `WHATSAPP_COUNTRY_CODE` (por defecto `54`).

## 3. Email

Definí `NOTIFY_DRIVER=smtp` y las variables `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` y `SMTP_FROM`.

## Detalles técnicos

- El punto único de envío es `src/lib/notifier.js`.
- `addHistory` (en `src/services/workflow.js`) dispara el aviso **después de confirmar la transacción**: si la operación falla, no se avisa nada.
- Un error de envío nunca frena el trabajo del personal: queda registrado y listo.
- Las suscripciones push se guardan en `push_subscriptions`. Si el celular las da de baja (HTTP 404/410), se borran solas.
- El service worker es `/sw.js` (en `src/public/js/sw.js`) y el manifiesto es `/manifest.webmanifest`.
- Las pruebas están en `test/notify.test.js`. La API de WhatsApp y el servicio push se simulan, así que no se envía nada real.
