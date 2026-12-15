# Granjita · Planeación de sucursales

Primera versión de análisis histórico para Corralito, Calle 7 y Calpulalpan. Sigue la identidad visual de Sistema Danny y conserva la separación entre análisis de ventas y operación con inventarios.

**Para empezar:** abre [Antecedentes en la aplicación publicada](https://danielsol11.github.io/sistema-abasto-granjita/#antecedentes). El [repositorio independiente](https://github.com/danielsol11/sistema-abasto-granjita) contiene el código completo, las pruebas y las instrucciones.

También puedes generar una copia autónoma con `npm run build:offline` y abrir `entrega/Granjita_Planeacion.html` con doble clic en Chrome o Edge. Una vez generado, ese HTML no necesita servidor, Node.js ni conexión a internet para utilizarse. La carpeta de entrega se genera localmente y no se incluye en el repositorio.

## Qué puedes utilizar

- Resumen con kilos, importe en MXN, productos, operaciones identificadas y cobertura.
- Comparaciones mensuales entre años y patrones por día de la semana.
- Productos, presentaciones, búsquedas y exportación de tablas.
- Mapa de ventas por día y hora real de compra.
- Referencias de siete días para los responsables de piso, basadas en días comparables.
- Calendario de cierres y fechas importantes.
- **Antecedentes**: carga de CSV, TSV, XLSX y XLS, relación de columnas, cobertura por año, mes, sucursal y hora, revisión de registros y respaldo completo.

La demostración inicial es sintética. No representa ventas, merma, inventarios ni resultados reales de la empresa. El cierre de Calle 7 incluido en la demostración también usa fechas ilustrativas: al cargar ventas reales debes registrar el intervalo correcto.

## Abrir en esta computadora

Para trabajar sin conexión, genera primero el archivo con `npm run build:offline` (requiere Node.js 22 o posterior). Después abre **entrega/Granjita_Planeacion.html** con doble clic y elige **Chrome o Edge**. Ese archivo incluye los estilos, las gráficas y el lector de Excel, por lo que puede usarse sin servidor ni instalación de paquetes. La copia ya generada en la computadora de desarrollo puede abrirse directamente.

Como alternativa, ejecuta **Iniciar Granjita.cmd** y abre `http://127.0.0.1:4173` en el navegador. En este modo debes conservar abierta la ventana del servidor. La alternativa requiere Node.js 22 o posterior, incluido en el entorno de Codex.

Para desarrollo también puedes ejecutar `npm start`. `npm run build` genera la carpeta estática y `npm run build:offline` regenera el HTML autónomo a partir de los archivos actuales. No se requiere instalar paquetes para estas tareas.

## Incorporar antecedentes de venta

1. Entra en **Antecedentes** o pulsa **Cargar ventas**.
2. Selecciona uno o varios archivos.
3. Revisa las columnas detectadas. Deben poder identificarse fecha, sucursal y producto o código, además de kilos o importe.
4. Revisa los registros. Si ya tienes un histórico real cargado, la opción predeterminada es **Agregar archivos nuevos** para conservar las incorporaciones anteriores. Al pasar de la demostración a ventas reales se reemplaza el ejemplo.
5. Incorpora la información y revisa la cobertura antes de comparar periodos. **Reemplazar el conjunto activo** es una elección explícita: utiliza un respaldo si necesitas conservar el histórico anterior.

La plantilla CSV incluye `fecha`, `hora`, `sucursal`, `codigo`, `producto`, `kilos`, `importe`, `presentacion` y `folio`.

Las sucursales admitidas son 001 Corralito, 002 Granja Calpulalpan y 003 Granja Calle 7, además de sus nombres conocidos. «Granjita» por sí solo es ambiguo y requiere identificar la sucursal.

La cantidad y su unidad de medida se mantienen separadas de la presentación comercial. Por ejemplo, un renglón puede tener `cantidad=250`, `um=kg` y `clasificacion=Cj`: se interpretan **250 kilos** y la presentación **Cj**. Las presentaciones caja, combo y mesa se conservan como tales; un combo no se convierte automáticamente en 1,000 kg.

Cuando no hay una columna de kilos explícita, la cantidad se utiliza como peso si su unidad de medida indica kg. Si la unidad no lo indica, puedes confirmar que la columna representa peso real mediante la opción correspondiente. Una cantidad medida en cajas, combos o mesas no aporta kilos por sí sola. Revisa especialmente las columnas **Cantidad vendida**, **Unidad de medida de la cantidad** y **Presentación / clasificación** durante la importación.

Los archivos de Excel usan la hoja `Datos` si existe, o la primera hoja con contenido. La importación muestra las hojas utilizadas y sus observaciones.

## Cobertura del histórico

**Antecedentes** muestra el conjunto completo conservado, aunque en el análisis hayas seleccionado filtros de producto o fecha. Permite consultar los años, meses, sucursales y horas que tienen registros, junto con la primera y última venta observadas.

Estas métricas describen **fechas y horas presentes en los datos**. No demuestran que un mes esté completo ni cuántos días abrió una sucursal. Los periodos sin registros no se rellenan con ventas cero y los cierres deben declararse por separado en el calendario operativo.

En **Archivos incorporados** se conserva cada fuente, su hoja o codificación, registros leídos, registros que siguen presentes y periodo observado. **Incorporado el** corresponde a la fecha de carga (`importedAt`), no a la fecha de venta ni a la modificación del archivo original. Los respaldos antiguos sin esa fecha muestran que no está registrada; no se inventa una fecha de incorporación.

## Cargar desde una ruta local

Esta alternativa requiere abrir el sistema con **Iniciar Granjita.cmd** o `npm start`. En **Antecedentes**, despliega **Cargar desde una ruta local** y escribe la ruta del archivo. Puede ser absoluta o relativa a la carpeta `Empresa_Codex`, por ejemplo `01_datos_crudos\ventas_2025.csv`.

El servidor local lee únicamente archivos CSV, TSV, XLS o XLSX dentro de `Empresa_Codex`, hasta **64 MB por archivo**, sin modificarlos. Rechaza rutas fuera de esa carpeta y accesos a carpetas ocultas o protegidas. Después de leerlo, se utiliza la misma revisión de columnas y registros que con el selector de archivos.

La lectura por ruta no está disponible al abrir el HTML con doble clic ni en GitHub Pages. En esos modos utiliza **Seleccionar archivos de ventas**. El navegador permite elegir archivos mediante ese selector sin dar al sitio acceso general a las carpetas del equipo.

## Exportes grandes

Selecciona los CSV o TSV grandes con **Seleccionar archivos de ventas**. El navegador revisa el formato y guarda los datos por bloques, con avance y opción de cancelar. El límite de 64 MB se mantiene en Excel y en la lectura por ruta local. Para agregar Excel a un histórico por bloques, guárdalo como CSV. Antecedentes muestra la cobertura completa. Resumen general consolida todo el rango elegido sin el tope de 200,000 registros. Las demás vistas de análisis detallado conservan ese límite por consulta. Si el periodo es demasiado amplio en esas vistas, acótalo por fecha, sucursal o producto.

Si necesitas preparar un exporte con muchas columnas, la utilidad local conserva el original:

```text
python scripts/preparar_csv.py "ruta/al/exporte.csv" --output-dir "ruta/a/ventas_preparadas" --rows-per-file 100000
```

La utilidad conserva las columnas necesarias y genera fragmentos nuevos para su importación. El espacio disponible en el navegador determina el tamaño del histórico que puedes guardar. El respaldo de un histórico cargado por bloques utiliza `.jsonl` y se restaura desde **Antecedentes**.

## Cómo interpretar las vistas

- Kilos e importe se calculan por separado. Los renglones sin una medida se identifican; el dato ausente no se vuelve cero.
- Cancelaciones y movimientos internos reconocidos se excluyen de las ventas. Las devoluciones negativas válidas se conservan.
- Las operaciones requieren folios. Los renglones no se interpretan como número de clientes.
- Las referencias usan la mediana de hasta ocho días comparables recientes del mismo día de la semana y requieren tres observaciones por medida. Son referencias históricas, no pedidos, disponibilidad ni garantía de venta.
- Los cierres declarados se excluyen de patrones y referencias. Si hay ventas dentro de un cierre, se conservan en los totales y se avisa de la coincidencia.
- Los días sin registros y sin cierre conocido no se suponen días abiertos con venta cero. Los promedios describen los días-sucursal observados.
- Al agregar antecedentes, reimportar exactamente el mismo archivo se omite. Entre archivos distintos solo se eliminan duplicados con identidad segura; los extractos superpuestos sin identificadores requieren revisión.

## Guardado y respaldo

Los registros se procesan en el navegador y el histórico preparado para análisis, las fuentes y el calendario se guardan localmente mediante IndexedDB. No se suben a un servidor compartido. La opción de ruta local solo devuelve el archivo solicitado desde el servidor de esta misma computadora al navegador.

Este guardado no constituye almacenamiento central ni una garantía de permanencia: depende del navegador, el perfil, el espacio y la configuración. Borrar sus datos puede eliminar el histórico local. El enlace de la aplicación y el código no contienen las bases que cargues después.

El archivo abierto con doble clic y la aplicación abierta en localhost no comparten automáticamente su almacenamiento. Tampoco lo comparten Chrome y Edge, otros perfiles ni otras computadoras. El comportamiento del almacenamiento de archivos locales depende del navegador y su configuración.

El HTML autónomo contiene la aplicación, no las ventas que cargues después. Antes de cambiar de forma de apertura, navegador o equipo, descarga un **respaldo completo** y restáuralo en la nueva ubicación.

Descarga periódicamente un **respaldo completo** desde **Antecedentes**. Ese JSON conserva las ventas, el calendario y las fuentes. El sistema valida su estructura antes de restaurarlo. También puedes exportar los antecedentes completos y las ventas filtradas o la tabla de productos en CSV, o utilizar Reporte para imprimir y guardar PDF desde el navegador.

## Enlace web y actualizaciones futuras

El código está en [danielsol11/sistema-abasto-granjita](https://github.com/danielsol11/sistema-abasto-granjita). La aplicación se publica mediante GitHub Pages desde la raíz de la rama `main`; al enviar cambios a esa rama, GitHub vuelve a generar el sitio. La primera publicación se verificó el 4 de diciembre de 2026.

El [enlace de Antecedentes](https://danielsol11.github.io/sistema-abasto-granjita/#antecedentes) sirve la aplicación estática con una demostración sintética. Los archivos reales, los respaldos y la configuración local se mantienen fuera del repositorio. En el enlace, las ventas se incorporan con el selector de archivos y el histórico sigue siendo propio de cada navegador. Las cargas actuales son manuales. La conexión diaria automática y el almacenamiento compartido siguen pendientes de definir e implementar con las fuentes y permisos correspondientes.

## Etapa posterior

El apartado Operación y pedidos documenta el alcance previsto para jefes de piso, call center, CEDIS, inventario y traspasos. Esas funciones no generan órdenes ni reservan producto en esta versión. La conexión con NetSuite, los usuarios compartidos y los pedidos requieren inventarios validados y acuerdos sobre responsables, cortes y entregas.

## Verificación

Instala las dependencias de pruebas con `npm install` y ejecuta `npm test`. La aplicación se ejecuta sin instalar dependencias. La lectura de Excel usa la distribución local de SheetJS y su licencia está en `vendor/`.
