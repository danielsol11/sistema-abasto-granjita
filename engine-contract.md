# Motor de análisis

`src/engine.mjs` es un módulo ES sin dependencias ni acceso a red o almacenamiento.

## Registro

`{ id, date: 'YYYY-MM-DD', hour: null | 0..23, branch: '001'|'002'|'003', code, product, kg: number|null, amount: number|null, unit, ticket: string|null, sourceId, lineId?, measureUnit?, quantity? }`.

Los kilos e importes ausentes permanecen `null`. Los negativos son válidos para devoluciones. `unit` conserva la presentación o clasificación comercial; `measureUnit` conserva la unidad de medida de `quantity`. Una presentación combo/caja/mesa no define una conversión a kilos.

Si falta un peso explícito y la unidad de la cantidad indica kg, `quantity` puede alimentar `kg` aunque la clasificación comercial sea `Cj`, `C` o `Mesa`. La opción explícita `quantityIsKg` también permite confirmar que la cantidad representa peso real. Sin unidad kg ni esa confirmación, una cantidad de cajas/combos/mesas no se convierte a peso. Las cantidades malformadas que conducen el cálculo se rechazan, sin desplazar columnas para intentar corregir el renglón.

## Funciones

- `inferMapping(headers)`: devuelve nombres de columnas para date, hour, branch, code, product, kg, amount, unit, measureUnit, quantity, ticket, movement, cancelled y lineId. Campos no encontrados: cadena vacía. `clasificacion` puede mapear a presentación, mientras `um` se mantiene como unidad de medida de la cantidad.
- `normalizeRows(rows, mapping, {sourceId, quantityIsKg=false, maxIssues=2000})`: devuelve `{records, issues, stats}`. Rechaza fechas, sucursales e importes malformados; excluye canceladas y traspasos explícitos. No deduplica sin folio y número de línea.
- `mergeRecords(existing,incoming)`: devuelve `{records,duplicates,conflicts,issues}`. Reconoce identidad segura por sucursal+fecha+folio+línea explícita o por sourceId+id. Ante valores conflictivos conserva el existente y avisa. Renglones idénticos de archivos distintos sin identidad de línea permanecen separados.
- `filterRecords(records,{branch,product,start,end,year,search})`: selecciona registros. `all` elimina el filtro de sucursal/producto/año. Sucursal desconocida produce selección vacía.
- `generateDemo()`: devuelve `{records,calendar,meta}`. Datos sintéticos deterministas, enero2025 a noviembre2026, tres sucursales y seis productos. El cierre enero2026 de Calle7 tiene fechas ilustrativas exclusivas de la demo.
- `analyze(records,calendar,filters)`: devuelve el resultado descrito abajo. Añade `filters.planningStart` para seleccionar el inicio de la referencia de7días; por defecto comienza al día siguiente de la última venta filtrada.
- `parseDate`, `parseHour`, `parseNumber`, `normalizeBranch`: utilidades. `parseNumber` retorna NaN para formato inválido y null para ausente; `parseHour` retorna null para formato inválido o ausente.

La normalización respeta `__sourceId`, `__sourceRow` y `__date1904` si los incorpora el lector de archivos. Los IDs se forman con hash de origen y fila original. `parseDate(serial,{date1904:true})` admite el calendario Excel1904 sin alterar otras columnas numéricas.

## Calendario

`{id,branch:'all'|'001'|'002'|'003',start,end,type:'cierre'|'evento',title,note}`. Los cierres se excluyen de patrones y referencias, pero las ventas registradas durante un cierre permanecen en los totales y generan advertencia.

## Resultado de analyze

- `records`: registros filtrados.
- `summary`: kg, amount, rows, operations, ticketCount, ticketRows, dates, branchDays, products, branches, avgDailyKg, avgDailyAmount, missingKgRows, missingAmountRows, missingHourRows, first, last.
- `daily`: `{date,label,weekday,kg,amount,rows,operations,...}`.
- `monthly`: `{year,month,date,label,kg,amount,rows,days,...}`. Solo meses con registros; no rellenar meses faltantes como ceros.
- `monthlyByYear`: `{year,values:[registros mensuales]}`.
- `weekdays`:7 elementos, lunes=0; `{weekday,label,kg,amount,days,kgDays,amountDays,avgKg,avgAmount,operations,...}`. Promedios por días-sucursal con datos válidos de la medida, fuera de cierres declarados.
- `hourly`:168 celdas `{weekday,hour,label,kg,amount,rows,days,kgDays,amountDays,activeDays,hasData,avgKg,avgAmount,operations,...}`. Denominador: días-sucursal del mismo weekday con hora y medida conocidas. Sin renglones en una celda: hasData=false y promedios null, no venta cero comprobada.
- `products`: `{code,product,kg,amount,rows,units:[...],operations,...}`, ordenado por `filters.metric` ('kg' predeterminado o 'amount').
- `coverage`: `{branch,name,color,first,last,days,rows,closedDays,missingDates,kg,amount,...}`. `missingDates` significa días sin registros ni cierre declarado, no prueba error de extracción ni cero ventas.
- `planning`: hasta21 referencias (7días por sucursal seleccionada): `{date,branch,name,weekday,label,closed,samples,kgSamples,amountSamples,kg,amount,hasReference,method}`. Mediana de hasta8 observaciones recientes del mismo weekday, mínimo3 por medida. Es referencia histórica, no pedido ni garantía.
- `quality`: warnings, closedSalesRows, closedSalesKg, closedSalesAmount, missingHourRows, missingKgRows, missingAmountRows, missingTicketRows, unobservedDays.
- `meta`: start, end, planningStart, weekdaysDenominator, hourlyDenominator, forecastMethod, currency ('MXN', sin conversiones).

`operations` solo se informa cuando TODOS los renglones del conjunto tienen folio. `ticketCount` sí cuenta los folios identificados de forma parcial. Ambos distinguen sucursal+fecha+folio. No representan clientes únicos.

## Antecedentes y fuentes

`src/history.mjs` expone `summarizeHistory(records, sources)`. Trabaja sobre registros ya normalizados y no accede a red ni almacenamiento. Su cobertura es independiente del calendario de cierres y de los filtros globales del análisis; la interfaz puede aplicar sus propios filtros de año/sucursal para explorarla.

- `summary`: renglones, primera/última fecha, número de años, meses, fechas y horas observadas, productos/sucursales y renglones sin hora, kilos o importe.
- `years` y `months`: periodos con registros, cantidad de renglones, fechas distintas y horas presentes. Un mes listado no implica cobertura completa.
- `hours`: horas 0..23 efectivamente registradas, renglones y fechas observadas. Las horas ausentes no se fabrican como ceros.
- `branches`: sucursal, renglones, fechas distintas, primera/última fecha y horas presentes.
- `sources`: conserva los metadatos de cada archivo y añade `accepted`, rango de fechas, días, años y horas a partir de los registros que siguen presentes en el histórico.

Las fuentes se relacionan mediante `signature`/`sourceId`/`id`; el lector calcula SHA-256 de cada archivo para reconocer una copia exacta. La aplicación añade `importedAt` por archivo al incorporar registros. Esa marca es fecha de carga, no de venta. Si un respaldo anterior no la contiene, se mantiene ausente. Agregar es la opción predeterminada al tener antecedentes reales; reemplazar es explícito. La transición desde demostración reemplaza sus datos y fechas ilustrativas.

## Persistencia y lectura local

`src/storage.mjs` conserva el estado en IndexedDB del navegador, con respaldo alternativo local cuando corresponde. No representa permanencia garantizada ni almacenamiento compartido. Archivo local, localhost, navegadores y perfiles no comparten automáticamente el histórico; el respaldo JSON permite trasladarlo.

`src/local-import.mjs` pertenece únicamente al servidor Node y no al bundle del navegador. `POST /api/local-file` recibe `{path}`, permite lectura de CSV/TSV/XLS/XLSX hasta 64 MiB dentro de `Empresa_Codex` y devuelve los bytes sin modificar el original. Resuelve rutas canónicas y restringe rutas protegidas, origen local y cuerpo JSON. En GitHub Pages o al abrir el HTML autónomo se usa el selector de archivos; no se dispone de ese endpoint.

La sincronización diaria automática, un backend de datos compartidos y la integración NetSuite todavía no están implementados. El repositorio y enlace publicados de este nuevo mini sistema siguen pendientes; este contrato no supone una URL de producción.
