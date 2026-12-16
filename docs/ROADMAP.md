# Integraciones pendientes y próximas etapas

## Integraciones preparadas (qué falta para activarlas)

| Integración | Estado | Para activarla |
|---|---|---|
| **Email** | Implementado (driver `smtp` con nodemailer) | Completar `NOTIFY_DRIVER=smtp` y `SMTP_*` en `.env`. Las plantillas están en `src/lib/notifier.js`. |
| **WhatsApp** | Tienda: enlace `wa.me` por producto con clic contado (funciona hoy con `BRAND_WHATSAPP`). Notificaciones: **implementado** con la Cloud API de Meta (aviso por cada movimiento del ticket, ver `docs/AVISOS.md`) | Crear la cuenta de WhatsApp Business Platform, aprobar la plantilla `novedad_ticket` y cargar `WHATSAPP_TOKEN` y `WHATSAPP_PHONE_NUMBER_ID` en Render. |
| **Almacenamiento en la nube** | Interfaz `put/get/stream/remove` en `src/lib/storage.js` | Agregar driver S3/R2 (`@aws-sdk/client-s3`) y `STORAGE_DRIVER=s3` + credenciales. |
| **Pagos online** | Medio "Mercado Pago" registrable manualmente (servicio técnico y tienda) | Integrar checkout/links de Mercado Pago y webhook que llame a `billing.registerPayment` (tickets) o `shop/sales.addPayment` (tienda). No integrado por decisión expresa. |
| **Firma digital certificada** | No incluida (se usa firma electrónica) | Si se requiere, integrar un prestador certificado (Ley 25.506) sobre los PDF ya versionados. |
| **Facturación electrónica (AFIP/ARCA)** | No incluida (los comprobantes de venta de la tienda dicen "no válido como factura") | Integrar WSFE a partir de `payments` y `shop_payments`. |

## Próximas etapas (no desarrolladas)

- Seguimiento GPS en vivo de retiros y entregas → `deliveries` ya modela los movimientos; se agregaría una tabla de posiciones y la app del repartidor.
- ~~Tienda de componentes y consignaciones~~ → **hecho en la etapa 2** (ver `docs/TIENDA.md`). Pendiente: descontar del inventario los repuestos usados en reparaciones (`parts_used` → `products`), carrito y checkout online.
- Recomendaciones y descuentos → `quotes.discount_cents` ya existe; se sumarían reglas y cupones.
- Automatizaciones avanzadas de WhatsApp → sobre la cola `notifications`.
- Aplicación auxiliar de detección de hardware → podrá subir su informe como adjunto `informe_hardware` (ya soportado) o vía API para completar `equipment`.
