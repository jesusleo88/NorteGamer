# Integraciones pendientes y próximas etapas

## Integraciones preparadas (qué falta para activarlas)

| Integración | Estado | Para activarla |
|---|---|---|
| **Email** | Implementado (driver `smtp` con nodemailer) | Completar `NOTIFY_DRIVER=smtp` y `SMTP_*` en `.env`. Las plantillas están en `src/lib/notifier.js`. |
| **WhatsApp** | Preparado: canal `whatsapp` en la tabla `notifications` y punto único de envío | Contratar WhatsApp Business API (Meta Cloud API o un BSP), aprobar plantillas y agregar el driver en `notifier.js`. |
| **Almacenamiento en la nube** | Interfaz `put/get/stream/remove` en `src/lib/storage.js` | Agregar driver S3/R2 (`@aws-sdk/client-s3`) y `STORAGE_DRIVER=s3` + credenciales. |
| **Pagos online** | Medio "Mercado Pago" registrable manualmente | Integrar checkout/links de Mercado Pago y webhook que llame a `billing.registerPayment`. |
| **Firma digital certificada** | No incluida (se usa firma electrónica) | Si se requiere, integrar un prestador certificado (Ley 25.506) sobre los PDF ya versionados. |
| **Facturación electrónica (AFIP/ARCA)** | No incluida | Integrar WSFE a partir de `payments`. |

## Próximas etapas (fuera del alcance de la etapa 1, no desarrolladas)

- Seguimiento GPS en vivo de retiros y entregas → `deliveries` ya modela los movimientos; se agregaría una tabla de posiciones y la app del repartidor.
- Tienda de componentes y consignaciones → nuevo módulo con productos/stock; `parts_used` y `sales` sirven de enlace.
- Recomendaciones y descuentos → `quotes.discount_cents` ya existe; se sumarían reglas y cupones.
- Automatizaciones avanzadas de WhatsApp → sobre la cola `notifications`.
- Aplicación auxiliar de detección de hardware → podrá subir su informe como adjunto `informe_hardware` (ya soportado) o vía API para completar `equipment`.
