# Circuito de reparación

## Estados del ticket

| # | Estado | Se llega por | Quién |
|---|---|---|---|
| 1 | Solicitud recibida | Solicitud web / alta por comercial o admin | Cliente, comercial, admin |
| 2 | Presupuesto enviado | Envío del presupuesto (genera documento PR) | Admin, comercial |
| 3 | Presupuesto aceptado / rechazado | Decisión del cliente (portal o presencial), con firma electrónica | Cliente |
| 4 | Retiro programado *(opcional)* | Programación de retiro a domicilio | Admin |
| 5 | Equipo recibido | Recepción con inventario, accesorios, estado físico y fotos (genera Acta AR) | Admin |
| 6 | En diagnóstico | Inicio del diagnóstico — **exige acta de recepción firmada** | Técnico |
| 7 | En reparación | Emisión de la orden de trabajo — **exige diagnóstico registrado** | Admin |
| 7b | Esperando autorización | Pedido de trabajo adicional (documento TA) | Técnico → Cliente |
| 8 | Control de calidad | Registro del control — **exige al menos una tarea y ninguna autorización pendiente** | Técnico |
| 9 | Listo para entregar | Trabajo terminado — **exige control aprobado**; genera Informe técnico | Técnico |
| 10 | Entregado | Firma del Acta de devolución por el cliente (confirma recepción) | Cliente |
| 11 | Cerrado | Cierre — **exige entrega; saldo cero o entrega con saldo autorizada** | Admin |
| — | Cancelado | Solo antes del ingreso del equipo, con motivo | Admin |

Las transiciones están definidas en `src/services/workflow.js`. Cualquier intento fuera de ellas
devuelve un error y no modifica nada. El cambio manual de estado (admin) solo permite transiciones
seguras (p. ej. cancelar antes del ingreso) y exige motivo.

## Reglas principales

- Los presupuestos solo se modifican antes de su aceptación; cada envío crea una **nueva versión** y reemplaza la anterior.
- El presupuesto aceptado y los adicionales aprobados conforman el **alcance autorizado** de la OT y el **total a cobrar**.
- No se registran pagos que superen el saldo. Los pagos no se borran: se anulan con motivo.
- El acta de devolución requiere saldo cero o autorización expresa (queda registrada como evento interno).
- Todo evento queda en la línea de tiempo con fecha, hora, estado, responsable y observaciones; los internos no se muestran al cliente.

## Permisos por rol

| Acción | Admin | Técnico | Comercial | Cliente |
|---|:-:|:-:|:-:|:-:|
| Ver tickets | Todos | Asignados | Propios | Solo el suyo |
| Crear solicitud / registrar clientes | ✔ | | ✔ | ✔ (web) |
| Preparar / modificar / enviar presupuestos | ✔ | | ✔ (propios) | |
| Aceptar / rechazar presupuesto | Presencial | | | ✔ |
| Programar retiro / registrar recepción | ✔ | | | |
| Firmar actas | Captura presencial | | | ✔ |
| Asignar técnico / emitir OT | ✔ | | | |
| Diagnóstico | ✔ | ✔ | | |
| Tareas, tiempos, repuestos, adicionales, control de calidad, finalizar | | ✔ | | |
| Autorizar adicionales | Presencial | | | ✔ |
| Registrar / anular pagos | ✔ | | | Consulta |
| Acta de devolución, cierre, cambio manual de estado | ✔ | | | |
| Seguimiento comercial y ventas | ✔ (seguim.) | | ✔ | |
| Usuarios, auditoría, notificaciones | ✔ | | | |
| Ver datos de contacto del cliente | ✔ | | ✔ | |

## Tienda (etapa 2)

Los estados de productos, consignaciones, ventas y consultas, y los permisos de la tienda están en [TIENDA.md](TIENDA.md).
