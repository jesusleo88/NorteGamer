# Etapa 2 · Tienda online, inventario y consignaciones

La tienda está **integrada** al sistema de la etapa 1: usa la misma base de datos, los mismos usuarios y
roles, los mismos clientes, la misma auditoría, el mismo portal de seguimiento y el mismo estilo visual.
No es una web aparte.

## Qué se vende

| Tipo | Cómo se carga | Propiedad |
|---|---|---|
| Componente nuevo comprado para reventa | *Inventario → Nuevo producto* (procedencia "Compra para reventa") | Propio |
| Componente usado comprado | *Nuevo producto* (procedencia "Compra de usado") | Propio |
| Equipo reacondicionado por el taller | *Nuevo producto* (procedencia "Reacondicionado") | Propio |
| PC Gamer / equipo armado por el negocio | *Inventario → Nueva PC armada* | Propio |
| Producto de un tercero en consignación | *Consignaciones → Recibir producto* | Del propietario |

## Catálogo público (`/tienda`)

- Categorías: Procesadores, Placas de video, Memorias RAM, Placas madre, Fuentes, Gabinetes, Refrigeración,
  SSD, Discos rígidos, Monitores, Periféricos, PC Gamer completas (y Equipos completos).
- Búsqueda por texto, filtros por categoría, estado (nuevo/usado/reacondicionado), marca y rango de precio;
  orden por precio. Secciones: destacados, recién publicados y vendidos.
- Solo se ven productos **publicados o reservados**. Los borradores, inactivos y devueltos no existen para el público.
- Ficha de producto: fotos reales, marca, modelo, categoría, características técnicas, estado, tiempo de uso,
  **pruebas registradas** (con fecha y resultado), observaciones, precio, disponibilidad, garantía y condiciones.
  - Si no hay pruebas registradas, la ficha dice "Sin registro": nunca afirma que algo fue probado.
  - Si no se cargaron características, lo dice en lugar de inventarlas.
  - Usado / nuevo / reacondicionado se distinguen con color y texto en tarjeta y ficha.
- Ficha PDF descargable (`/tienda/p/:slug/ficha.pdf`) — ficha comercial para la PC armada.
- Botón de **WhatsApp** (se muestra solo si se configura `BRAND_WHATSAPP`): abre `wa.me` con un mensaje que
  identifica el producto y cuenta el clic para los reportes.
- Formulario de **consulta** (requiere teléfono o email y consentimiento de datos) → queda en *Consultas*.

## Consignaciones

**Interpretación usada** (revisarla con el negocio):

- *Precio mínimo acordado* = lo mínimo por lo que el propietario acepta que se venda.
- *Precio de publicación* ≥ precio mínimo.
- *Comisión del negocio*: porcentaje sobre el precio final de venta **o** monto fijo.
- *Importe del propietario* = precio final de venta − comisión. Se calcula solo al vender.
- Vender por debajo del mínimo exige registrar la **autorización del propietario** (queda en la venta y en el historial).

Circuito y estados:

```
Recibido → Pendiente de revisión → Aprobado para publicar → Publicado ⇄ Reservado
   → Vendido → Pendiente de liquidación (venta cobrada al 100 %) → Liquidado
Retirado por el propietario (desde cualquier estado previo a la venta)
```

- **Sin condiciones registradas no se puede aprobar ni publicar** (bloqueo en servidor, no solo en pantalla).
- Al recibir se emite el **comprobante de recepción** (PDF versionado; cada cambio de condiciones genera una nueva versión).
- Al liquidar se emite el **comprobante de liquidación** con precio de venta, comisión, importe pagado, medio y referencia.
  No se puede liquidar antes de que la venta esté cobrada por completo ni dos veces.
- El propietario sigue su consignación en `/seguimiento` con el número `CS-…` y su código privado.
  Ve estado, historial público y comprobantes; **no** ve datos del comprador.

## Inventario

- Código interno por categoría (`GPU-0001`, `PCG-0001`…), n.º de serie, costo de adquisición, precio,
  procedencia, estado, ubicación física, fecha de ingreso y disponibilidad.
- Usados, reacondicionados, PC armadas y consignaciones son **unidades únicas** (stock 1).
- Cada ingreso, compra, venta, anulación, ajuste, uso en armado o devolución queda en *Movimientos* con el stock resultante.
- **No se puede vender dos veces la misma unidad**: el descuento de stock es una única operación condicional
  en la base (`UPDATE … WHERE stock_qty >= n`); si dos ventas compiten, la segunda falla y se revierte entera.
- Compras: reposición de productos con stock (costo promedio ponderado).
- Productos con operaciones no se borran: se desactivan. Solo se elimina un producto sin ventas ni movimientos posteriores al alta.

## PC armadas

- Componentes del inventario propio (salen del stock con movimiento "Usado en PC armada") o comprados
  aparte (descripción + costo). Slots: CPU, placa madre, RAM, GPU, almacenamiento, fuente, gabinete, refrigeración, otros.
- Calcula costo de componentes, mano de obra, otros costos, costo total, ganancia estimada, margen sobre precio y recargo sobre costo.
- Mientras está en borrador se pueden agregar/quitar componentes (al quitarlos vuelven al stock).
- Ficha pública con bloque "Componentes" y ficha comercial PDF.

## Ventas (`/inventario/ventas`)

- Registra cliente (existente o nuevo), productos, precio, descuento, medio de pago, vendedor, fecha,
  estado de pago (pendiente / parcial / pagado) y estado de entrega.
- Puede originarse en una consulta (la consulta queda "Terminó en venta").
- Descuenta stock, registra movimientos, guarda el costo del momento (para el margen) y emite el
  comprobante de venta (PDF, **no válido como factura**). El comprador consulta su compra en `/seguimiento` con `VT-…` + código.
- Pagos parciales; administración puede anular pagos y ventas (la anulación repone stock y devuelve la consignación a "Publicado").

## Reportes (`/inventario/reportes`, solo administración)

Ventas del mes, ingreso propio, margen bruto, cobrado (tienda y servicio técnico), productos publicados y
vendidos, stock disponible, valor del inventario propio (a costo y a precio), consignaciones por estado,
pendientes de liquidar, liquidaciones del mes, ventas de los últimos 12 meses, ventas por vendedor, más vendidos y más consultados.

**Criterio contable**: ingreso propio = ventas de productos propios + comisiones. El importe del propietario
de una consignación **no** es ingreso del negocio (es un saldo a pagar).

## Permisos

| Acción | Admin | Comercial | Técnico | Cliente / público |
|---|:-:|:-:|:-:|:-:|
| Ver catálogo público | ✔ | ✔ | ✔ | ✔ |
| Ver productos en el panel | ✔ | ✔ (sin costos ni proveedores) | ✔ (sin costos) | — |
| Crear / editar / publicar / desactivar productos, fotos, stock, compras | ✔ | — | — | — |
| Registrar pruebas técnicas | ✔ | — | ✔ | — |
| Consignaciones (recepción, condiciones, liquidación) | ✔ | — | — | — |
| PC armadas y costos | ✔ | — | — | — |
| Consultas | ✔ (todas) | ✔ (sin asignar y propias) | — | envía desde la ficha |
| Registrar ventas y pagos, entregar, reservar | ✔ | ✔ (solo sus ventas y sus clientes) | — | — |
| Anular pagos / ventas | ✔ | — | — | — |
| Reportes de la tienda | ✔ | — | — | — |
| Portal | — | — | — | solo su propia operación (ticket, consignación o compra) |

## Qué está terminado y qué necesita integraciones

Terminado y probado: catálogo, fichas, consultas, inventario, movimientos, compras, consignaciones completas
con comprobantes, PC armadas con costos y margen, ventas con pagos y entregas, reportes, permisos, portal del
propietario y del comprador, datos demo.

Necesita una integración externa (no desarrollada):

- **Pagos online** (Mercado Pago u otro): no integrado, como se pidió. Los pagos se registran manualmente.
- **WhatsApp**: hoy es un enlace `wa.me` (no requiere API). Respuestas automáticas requerirían WhatsApp Business API.
- **Facturación electrónica (ARCA/AFIP)**: los comprobantes de venta no son facturas.
- **Revisión legal** de las cláusulas del comprobante de consignación y de las condiciones de venta de usados
  (están en `src/services/shop/documents.js`, marcadas como modelo).
