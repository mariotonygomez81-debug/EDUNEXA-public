# EDUNEXA — Diseño de provisionamiento aislado de identidades Auth sintéticas

Estado: provisionador local y registro de mapeos Auth por lote implementados en código; no ejecutados. La creación de identidades sigue requiriendo autorización explícita y ejecución en Supabase local descartable.
Alcance: exclusivamente `colegio-demo`, datos de prueba `.test`, sin correos, invitaciones ni credenciales compartidas.

## Decisión recomendada

Separar tres operaciones que hoy aparecen parcialmente acopladas:

1. **Provisionar identidad Auth sintética**: crear una identidad nueva, solo en un entorno Supabase local descartable y aislado.
2. **Aprobar membresía institucional**: operación posterior, individual y explícita del Administrador institucional de `colegio-demo`.
3. **Resolver relaciones**: vincular tutores/alumnos y asignaciones solo cuando las entidades y membresías requeridas existan y estén activas.

La creación de Auth no debe estar disponible desde el importador ni desde la Edge Function remota `manage-institution-users`.

## Opciones consideradas

| Opción | Ventaja | Riesgo / límite | Decisión |
|---|---|---|---|
| Crear Auth en el proyecto remoto con `auth.admin.createUser` | API administrativa y sin necesidad de invitación | Toca Auth real compartido; un error de alcance puede contaminar cuentas reales; contradice el aislamiento pedido | Rechazada |
| Crear usuarios con `signUp` desde el navegador | No requiere service role | Confirmación/OTP puede enviar correo; cliente controla el flujo y no puede fijar metadatos de confianza | Rechazada |
| Crear Auth en Supabase local descartable | Aísla Auth, DB y sesiones de prueba; no afecta identidades reales | Requiere levantar y mantener un stack local separado | Recomendada |
| Reutilizar identidades Auth existentes | No crea usuarios nuevos | Riesgo de convertir o asociar una cuenta real; el código debe verificar el marcador de confianza y la ausencia de membresías externas | Solo para identidades ya aisladas y verificadas |

## Flujo propuesto

### A. Entorno de provisionamiento

- Usar una instancia Supabase local descartable y exclusiva para el dataset de prueba.
- El provisionador debe rechazar cualquier URL distinta de `http://127.0.0.1:54321`; no se admiten `localhost`, IPv6, puertos alternativos ni hosts remotos.
- Exigir además una confirmación explícita de entorno de prueba, por ejemplo `EDUNEXA_SYNTHETIC_AUTH_PROVISIONING=true`.
- No incluir una ruta de provisionamiento en la Edge Function desplegada ni en el cliente web.
- No aceptar una URL de proyecto, clave de servicio o contraseña por parámetros de fila del CSV.
- No permitir que el script cambie de proyecto por argumentos libres.

### B. Identidades individuales

Para cada correo `.test`:

- Validar formato, dominio exacto `.test`, unicidad dentro del paquete y ausencia en el Auth local.
- Crear una identidad nueva mediante la API administrativa desde un proceso exclusivamente servidor/local.
- Generar una contraseña criptográficamente aleatoria, única por identidad (mínimo 32 bytes aleatorios); nunca usar contraseñas compartidas, DNI, fechas ni valores del CSV.
- Confirmar el correo únicamente en el Auth local para evitar el envío de confirmaciones. No ejecutar `inviteUserByEmail`, `signUp`, OTP ni recuperación por correo.
- Establecer desde el servidor `app_metadata.edunexa_synthetic=true` y `app_metadata.synthetic_institution_slug=colegio-demo`.
- No marcar identidades reales preexistentes como sintéticas. Si el correo ya existe, abortar esa fila sin mutar la cuenta.
- No guardar contraseñas en CSV, manifiestos, logs, auditoría, Git, localStorage ni respuestas de la aplicación.

### C. Entrega de credenciales

La contraseña no debe aparecer en el informe de preimportación ni ser visible en el panel de Administrador.

El provisionador local debe emitir un artefacto de credenciales por identidad, cifrado con una clave/contraseña individual que no se almacene en el mismo directorio ni se registre. La clave se entrega por un canal separado. El operador entrega cada artefacto únicamente al participante de prueba correspondiente. Si no existe un canal seguro individual, no se exportan contraseñas: se difiere el acceso de esa identidad.

Los archivos temporales deben tener permisos restrictivos, no sincronizarse a la nube y eliminarse después de la entrega. No generar un ZIP único con todas las contraseñas en claro.

### D. Aprobación de membresía

La acción actual `prepare_synthetic_membership` debe seguir siendo una operación separada:

- Solo `colegio-demo`.
- Solo Administrador institucional activo con `memberships.manage`.
- Aprobación explícita por identidad, motivo obligatorio y registro de auditoría.
- Verificar `app_metadata` confiable, correo confirmado y ausencia de membresías en otras instituciones.
- Rechazar cualquier usuario ya existente con membresía institucional; no reactivar ni cambiar roles automáticamente.
- Crear membresía y rol en una transacción RPC atómica, incluyendo el perfil Tutor cuando corresponda y su configuración de notificaciones apagada.
- Registrar el identificador externo y el ID interno para la resolución posterior de relaciones.
- La acción Superadmin permanece estrictamente de solo lectura.

### E. Relaciones posteriores

- Vínculos tutor-alumno: exigir tutor con membresía activa, registro `guardians`, alumno y legajo institucional existente; comprobar que ambos pertenecen a `colegio-demo`.
- Asignaciones de personal: exigir membresía activa y rol permitido (`teacher` o `prefect`), curso, división y materia-curso existentes y pertenecientes a la misma institución.
- Resolver siempre por mapeos externos persistidos y verificar el destino en la institución; no confiar solo en los códigos del CSV.
- Mantener diferidas las filas cuya dependencia no esté confirmada. No inferir ni completar relaciones.

## Hallazgos del código actual

- `manage-institution-users/index.ts` no crea identidades Auth: busca usuarios con `listUsers` y exige que ya estén confirmados y marcados como sintéticos. Es correcto que no cree usuarios en el proyecto remoto, pero falta el provisionador aislado local.
- La búsqueda actual recorre como máximo 10 páginas de 1.000 usuarios. Si el Auth local supera ese límite, no puede asegurar ausencia; el futuro provisionador debe abortar ante un resultado incompleto o utilizar una lista de IDs/email propia del lote y comprobación exacta.
- La acción de membresía crea varias filas con compensación manual si falla una etapa. La solución robusta es una RPC transaccional con restricciones únicas y auditoría en la misma transacción; la compensación manual puede fallar y dejar residuos.
- La UI permite seleccionar filas `.test`, pero el preinforme debe seguir siendo solo informativo. La autorización real siempre se vuelve a validar en servidor.
- El importador debe seguir bloqueando la creación automática de cuentas, membresías, invitaciones, restauraciones y reseteos.
- No se debe almacenar ni mostrar la contraseña temporal en progreso, errores, trazas o resultados de importación.

## Criterios de aceptación antes de implementar

1. Un provisionador ejecutado contra cualquier host no local falla antes de leer el paquete o usar la clave administrativa.
2. Cada identidad creada tiene UUID, correo `.test` único y contraseña aleatoria distinta.
3. No se envía ninguna solicitud a endpoints de correo, invitación, OTP o recuperación.
4. Ninguna cuenta preexistente se modifica ni se marca como sintética.
5. El provisionador no crea membresías ni roles.
6. El flujo de aprobación no puede operar sobre otras instituciones ni sobre Superadmin.
7. Las credenciales no aparecen en logs, respuestas HTTP, auditoría, archivos del repositorio ni almacenamiento del navegador.
8. Vínculos y asignaciones quedan diferidos hasta comprobar todas sus dependencias.
9. La creación de membresía, rol, perfil de tutor, mapeo y auditoría es atómica.
10. El mecanismo puede apagarse eliminando la instancia local y sus artefactos sin tocar Supabase remoto.

## Referencias técnicas

- Supabase Auth Admin `createUser`: operación solo servidor; permite confirmar correo mediante `email_confirm: true`. La documentación advierte que nunca debe exponerse la clave service role en el navegador.
- Supabase Auth Users: correo no confirmado no puede iniciar sesión por defecto; `app_metadata` es administrada por servidor y no editable por el usuario, a diferencia de `user_metadata`.
- El uso de `email_confirm: true` se limita aquí al Auth local descartable. No se recomienda desactivar confirmaciones en el proyecto remoto.

## Provisionador local preparado

Implementación: `scripts/provision-synthetic-auth-local.mjs`.

- Exige exactamente los 14 archivos CSV v1.1 en la raíz del ZIP, pero procesa exclusivamente `personal_institucional.csv` y `tutores.csv`; los otros archivos solo se exigen como parte del paquete y nunca se usan para crear identidades.
- Rechaza cualquier URL distinta de `http://127.0.0.1:54321`, antes de leer el ZIP o usar la clave administrativa.
- Requiere `EDUNEXA_SYNTHETIC_AUTH_PROVISIONING=true`, clave service-role local y directorios absolutos separados, externos al repositorio.
- Requiere una clave AES-256 individual por correo, provista en archivos externos `<sha256-email>.key`; valida estrictamente hexadecimal de 64 caracteres o Base64 canónico de 32 bytes, rechaza symlinks y exige permisos 0600 o más restrictivos en Unix.
- Los directorios de claves y artefactos se crean/verifican como directorios reales, se rechazan symlinks en el destino final y se fuerzan permisos 0700 en Unix. Los artefactos se escriben con 0600.
- Sin `--execute`, solo valida el ZIP, duplicados, identidades existentes y claves disponibles; no crea usuarios.
- Con `--execute`, genera contraseñas aleatorias distintas de 48 bytes, crea usuarios Auth confirmados solo en el Supabase local y escribe un artefacto AES-256-GCM por identidad con permisos restrictivos.
- No crea membresías ni roles. Cuando se ejecuta para un lote staged concreto, registra únicamente el mapeo externo → UUID Auth en `edunexa_local_import_auth_mappings`, mediante una RPC protegida por el guard PostgreSQL local. No crea perfiles Tutor, membresías ni relaciones. No llama a invitaciones, registro público, OTP ni recuperación de contraseña.
- Si falla la fase de creación o escritura, elimina los artefactos parciales y solicita la eliminación de únicamente los usuarios creados durante esa ejecución; informa expresamente los fallos de limpieza o rollback.
- El cotejo de Auth aborta si alcanza el límite de 10.000 usuarios sin confirmar el final de la lista.

Variables requeridas:

```sh
EDUNEXA_SYNTHETIC_AUTH_PROVISIONING=true
EDUNEXA_LOCAL_SUPABASE_URL=http://127.0.0.1:54321
EDUNEXA_LOCAL_SUPABASE_SERVICE_ROLE_KEY=<clave-service-role-local>
EDUNEXA_LOCAL_IMPORT_BATCH_ID=<UUID del lote staged>
EDUNEXA_LOCAL_IMPORT_INSTITUTION_ID=<UUID de la institución local>
EDUNEXA_CREDENTIAL_KEYS_DIR=/ruta/externa/keys
EDUNEXA_CREDENTIAL_OUTPUT_DIR=/ruta/externa/credentials
```

Uso de validación (no crea identidades):

```sh
node scripts/provision-synthetic-auth-local.mjs /ruta/externa/paquete.zip
```

La creación requiere un paso separado y explícito con `--execute`, el lote y la institución local indicados. Al registrar cada identidad verifica el marcador Auth sintético, el correo `.test`, el slug institucional y la ausencia de membresías externas. Si no puede registrar el mapeo, revierte las identidades creadas durante esa ejecución. No ejecutar ese paso sin autorización específica. Cada archivo de clave debe contener 32 bytes en hexadecimal o Base64; la clave se entrega al destinatario por un canal separado. Los artefactos no contienen la clave y no deben colocarse en el repositorio ni en almacenamiento sincronizado.

## Estado de ejecución

El provisionador fue agregado al repositorio, pero no se ejecutó. No se crearon cuentas ni se generaron contraseñas durante esta implementación. No se crearon membresías, roles ni perfiles. No se ejecutaron migraciones ni se configuraron variables. No se desplegó Edge Functions, Render o Supabase. No se ejecutaron preinformes, importaciones, invitaciones, restauraciones, reseteos, tests ni builds.
