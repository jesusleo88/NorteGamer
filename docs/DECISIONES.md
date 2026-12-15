# Decisiones técnicas

1. **Monolito Express con render en servidor (EJS) en lugar de SPA.** Menos piezas, sin paso de build, carga rápida en celulares, formularios que funcionan aun sin JavaScript y seguridad más simple (sesiones + CSRF). Si en el futuro se requiere una app móvil o una SPA, la capa `services/` ya está separada de HTTP y se puede exponer como API.
2. **Knex + migraciones portables.** PostgreSQL para producción y SQLite para demo/desarrollo con el mismo esquema. Las pruebas se ejecutaron sobre ambos motores.
3. **Importes en centavos (enteros)** para evitar errores de redondeo; el ingreso acepta formato argentino (`15.000,50`).
4. **Máquina de estados explícita con reglas (guards)** en un único módulo: garantiza que no se saltee documentación (no hay diagnóstico sin acta firmada, ni entrega sin acta de devolución firmada, etc.).
5. **Documentos como snapshot inmutable + hash**: lo firmado no cambia aunque luego se editen datos del cliente o del equipo; el PDF se regenera idéntico en cualquier momento.
6. **Firma electrónica (no digital)**: registro de aceptación con evidencias (fecha, hora, IP, dispositivo, trazo, versión, hash). Se aclara en pantalla y en el PDF que no es firma digital certificada (Ley 25.506).
7. **Acceso del cliente por ticket + código privado** (sin cuentas): simple para el cliente y acotado a un único ticket. El código se guarda hasheado y se muestra una sola vez; administración puede regenerarlo.
8. **Archivos re-codificados con sharp** (elimina metadatos y neutraliza imágenes maliciosas) y almacenados fuera de la carpeta pública con un driver intercambiable (`lib/storage.js`).
9. **Notificaciones desacopladas**: toda notificación se registra en `notifications`; el envío real depende del driver (`log` o `smtp`). Un fallo de envío nunca interrumpe el circuito.
10. **Separación de funciones**: el técnico ejecuta y documenta el trabajo; administración no carga tareas en su nombre; el comercial no registra pagos ni recepciones.
11. **Datos de demostración identificados**: usuarios `*.demo`, clientes `[DEMO]`, tickets con insignia DEMO, banda roja en el panel y marca de agua "DEMOSTRACIÓN" en los PDF. El seed se niega a ejecutarse con `NODE_ENV=production`.
12. **Textos legales modelo** (condiciones del acta, privacidad) marcados para revisión del asesor legal.

## Etapa 2 (tienda)

13. **La tienda es un módulo del mismo monolito** (`services/shop/*`, `routes/shop.js`, `routes/inventory.js`), con las mismas sesiones, roles, auditoría y clientes. El propietario de una consignación y el comprador son `clients`, igual que en el servicio técnico.
14. **Unidad única para usados, reacondicionados, PC armadas y consignaciones**: cada unidad es un producto con su propio código, serie, fotos y pruebas. Lo nuevo con stock usa cantidad.
15. **Descuento de stock atómico** (`UPDATE … WHERE stock_qty >= n` dentro de la transacción de la venta): imposible vender dos veces la misma unidad, aun con dos vendedores al mismo tiempo.
16. **Costo congelado en la venta** (`shop_sale_items.unit_cost_cents`): el margen histórico no cambia si después se actualiza el costo del producto.
17. **Reparto de consignación calculado en el servidor** al vender (porcentaje redondeado al centavo o monto fijo) y guardado en la venta y en la consignación; la pantalla solo muestra una vista previa.
18. **Publicación con bloqueos en el servidor**: sin precio, garantía, stock, foto o (en consignación) condiciones aprobadas, no se publica.
19. **Comprobantes de la tienda con el mismo esquema de snapshot + hash + versión** que los documentos de la etapa 1 (`shop_documents`), sin firma digital.
20. **Sin pagos online** hasta autorización expresa; los cobros se registran manualmente igual que en el taller.
