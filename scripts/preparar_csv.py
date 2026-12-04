#!/usr/bin/env python3
"""Reduce a historical CSV to planning fields, one record at a time.

Example:
    python scripts/preparar_csv.py ventas.csv --output-dir preparados \
        --rows-per-file 100000

The original file is opened only for reading. New fragments are UTF-8 with BOM
and semicolon-delimited. Presentation and weight remain separate: a COMBO is
never converted to 1,000 kg. There are no third-party dependencies.
"""

from __future__ import annotations

import argparse
import codecs
import csv
from dataclasses import dataclass, field
from pathlib import Path
import sys
import unicodedata
import uuid


DEFAULT_ROWS_PER_FILE = 100_000
MAX_ROWS_PER_FILE = 750_000
READ_CHUNK_SIZE = 1024 * 1024
SAMPLE_CHARS = 128 * 1024
BASE_HEADERS = (
    "fecha", "hora", "sucursal", "codigo", "producto", "kilos", "importe",
    "presentacion", "folio", "cancelada", "tipo_movimiento",
)

ALIASES = {
    "fecha": ("fecha_solo_dia", "fecha_sin_hora", "fecha", "fecha_venta", "fecha_de_venta", "fecha_movimiento"),
    "hora": ("hora", "hora_venta", "hora_de_venta"),
    "sucursal": ("sucursal_codigo", "codigo_sucursal", "sucursal", "sucursal_nombre", "nombre_sucursal", "almacen"),
    "codigo": ("codigo_producto_base", "codigo_producto", "codigo", "sku", "codigo_sap", "producto"),
    "producto": ("descripcion_sin_clasificacion", "descripcion", "nombre_producto", "producto_descripcion", "articulo", "producto"),
    "kilos": ("kilos", "kg", "kilogramos", "peso_kg", "peso_en_kg", "peso_neto_kg", "kilos_vendidos", "cantidad_kg"),
    "importe": ("importe", "ventas", "importe_venta", "importe_total", "total_venta", "monto", "venta"),
    "presentacion": ("presentacion", "um", "unidad_medida", "unidad_de_medida", "unidad"),
    "unidad_cantidad": ("um", "unidad_medida", "unidad_de_medida", "unidad"),
    "folio": ("folio_nota_de_venta", "folio_nota", "folio", "ticket", "numero_nota", "no_nota", "folio_ticket", "folio_venta"),
    "cancelada": ("cancelada", "cancelado", "cancelacion", "anulada", "estado_cancelacion"),
    "tipo_movimiento": ("tipo_movimiento", "tipo_venta", "tipo_operacion", "movimiento", "operacion", "tipo_documento"),
    "cantidad": ("cantidad", "cantidad_vendida", "cant", "unidades"),
    "id_linea": ("id_linea", "identificador_linea", "id_renglon", "renglon", "linea", "id_detalle", "folio_detalle", "detalle_id", "id_movimiento"),
}
KG_UNITS = frozenset(("kg", "kgs", "kilo", "kilos", "kilogramo", "kilogramos"))


@dataclass
class PreparationStats:
    input_rows: int = 0
    output_rows: int = 0
    blank_rows: int = 0
    files: list[Path] = field(default_factory=list)
    encoding: str = ""
    delimiter: str = ""


class PreparationError(Exception):
    """An import failure without historical row contents in the message."""

    def __init__(self, message: str, stats: PreparationStats | None = None):
        super().__init__(message)
        self.stats = stats


def normalize_header(value: str) -> str:
    value = unicodedata.normalize("NFKD", value.lstrip("\ufeff").strip().lower())
    value = "".join(char for char in value if not unicodedata.combining(char))
    result = []
    separator = False
    for char in value:
        if char.isalnum():
            if separator and result:
                result.append("_")
            result.append(char)
            separator = False
        else:
            separator = True
    return "".join(result)


def detect_encoding(path: Path) -> str:
    """Validate UTF-8 incrementally, so a late legacy byte is not overlooked."""
    with path.open("rb") as source:
        prefix = source.read(4)
        if prefix.startswith(codecs.BOM_UTF16_LE) or prefix.startswith(codecs.BOM_UTF16_BE):
            return "utf-16"
        source.seek(0)
        decoder = codecs.getincrementaldecoder("utf-8-sig")("strict")
        try:
            while chunk := source.read(READ_CHUNK_SIZE):
                decoder.decode(chunk, final=False)
            decoder.decode(b"", final=True)
        except UnicodeDecodeError:
            return "cp1252"
    return "utf-8-sig"


def _sample_rows(sample: str, delimiter: str) -> list[list[str]]:
    # The final sampled physical line may cut a quoted field; ignore that last
    # partial record only for delimiter detection. Full parsing remains strict.
    result = []
    try:
        for row in csv.reader(sample.splitlines(keepends=True), delimiter=delimiter, strict=True):
            if any(value.strip() for value in row):
                result.append(row)
            if len(result) >= 20:
                break
    except csv.Error:
        pass
    return result


def detect_delimiter(sample: str) -> str:
    sample = sample.lstrip("\ufeff")
    first_line = sample.splitlines()[0].strip(" ") if sample.splitlines() else ""
    if first_line.lower().startswith("sep=") and first_line[4:] in (";", ",", "\t"):
        return first_line[4:]
    best_delimiter, best_score = ";", float("-inf")
    for delimiter in (";", ",", "\t"):
        rows = _sample_rows(sample, delimiter)
        if not rows:
            continue
        width = len(rows[0])
        matches = sum(len(row) == width for row in rows)
        score = width + 100 * matches / len(rows) if width > 1 else -1
        if score > best_score:
            best_delimiter, best_score = delimiter, score
    return best_delimiter


def build_mapping(headers: list[str]) -> dict[str, tuple[int, ...]]:
    normalized = [normalize_header(value) for value in headers]
    relevant_names = {alias for aliases in ALIASES.values() for alias in aliases}
    repeated = {name for name in normalized if name in relevant_names and normalized.count(name) > 1}
    if repeated:
        raise PreparationError("Hay encabezados repetidos en campos utilizados. Aclara sus nombres antes de preparar la base.")
    mapping = {
        field_name: tuple(normalized.index(alias) for alias in aliases if alias in normalized)
        for field_name, aliases in ALIASES.items()
    }
    if not mapping["fecha"]:
        raise PreparationError("No se encontró una columna de fecha reconocible.")
    if not mapping["sucursal"]:
        raise PreparationError("No se encontró una columna de sucursal o almacén reconocible.")
    if not mapping["codigo"] and not mapping["producto"]:
        raise PreparationError("No se encontró una columna de código o producto reconocible.")
    if not any(mapping[key] for key in ("kilos", "cantidad", "importe")):
        raise PreparationError("No se encontró una columna de kilos, cantidad o importe reconocible.")
    return mapping


def _pick(row: list[str], indices: tuple[int, ...]) -> str:
    for index in indices:
        if index < len(row) and row[index].strip() != "":
            return row[index]
    return ""


def canonical_row(row: list[str], mapping: dict[str, tuple[int, ...]], headers: tuple[str, ...]) -> dict[str, str]:
    result = {name: _pick(row, mapping[name]) for name in headers}
    if not result["codigo"]:
        result["codigo"] = result["producto"]
    if not result["producto"]:
        result["producto"] = result["codigo"]
    # Only a declared kilogram unit permits using quantity as a weight. All
    # values remain source strings, including decimal commas and leading zeros.
    quantity_unit = _pick(row, mapping["unidad_cantidad"]) or result["presentacion"]
    if not result["kilos"] and normalize_header(quantity_unit) in KG_UNITS:
        result["kilos"] = _pick(row, mapping["cantidad"])
    return result


def prepare_csv(input_path: str | Path, output_dir: str | Path, rows_per_file: int = DEFAULT_ROWS_PER_FILE) -> PreparationStats:
    """Stream a source CSV into uniquely named, reduced fragments.

    Completed fragments survive a subsequent malformed row. The incomplete
    fragment created by this call is removed on error; no pre-existing file or
    source file is replaced or deleted.
    """
    if not isinstance(rows_per_file, int) or not 1 <= rows_per_file <= MAX_ROWS_PER_FILE:
        raise PreparationError(f"Las filas por archivo deben estar entre 1 y {MAX_ROWS_PER_FILE}.")
    source_path = Path(input_path).expanduser().resolve()
    destination = Path(output_dir).expanduser().resolve()
    if not source_path.is_file():
        raise PreparationError("El archivo de entrada no existe o no es un archivo regular.")
    if destination.exists() and not destination.is_dir():
        raise PreparationError("La salida debe ser una carpeta, no un archivo.")
    stats = PreparationStats()
    try:
        stats.encoding = detect_encoding(source_path)
        with source_path.open("r", encoding=stats.encoding, newline="") as sample_source:
            sample = sample_source.read(SAMPLE_CHARS)
        stats.delimiter = detect_delimiter(sample)
    except UnicodeError as error:
        raise PreparationError("No se pudo leer la codificación del archivo como UTF-8 o Windows-1252.", stats) from error
    except OSError as error:
        raise PreparationError("No se pudo abrir el archivo de entrada para lectura.", stats) from error

    # A long unused comments column must not force a full-file in-memory read.
    csv.field_size_limit(16 * 1024 * 1024)
    run_id = uuid.uuid4().hex[:12]
    stream = None
    writer = None
    current_path = None
    current_rows = 0

    def finish_fragment() -> None:
        nonlocal stream, writer, current_path, current_rows
        if stream is None:
            return
        stream.close()
        stats.files.append(current_path)
        stats.output_rows += current_rows
        stream = writer = current_path = None
        current_rows = 0

    try:
        with source_path.open("r", encoding=stats.encoding, newline="") as source:
            reader = csv.reader(source, delimiter=stats.delimiter, strict=True)
            source_headers = None
            for values in reader:
                if not any(value.strip() for value in values):
                    continue
                if (len(values) == 1 and values[0].strip().lower() in ("sep=;", "sep=,", "sep=")) or (len(values) == 2 and values[0].strip().lower() == "sep=" and values[1] == ""):
                    continue
                source_headers = values
                break
            if source_headers is None:
                raise PreparationError("El archivo está vacío y no tiene encabezados.", stats)
            mapping = build_mapping(source_headers)
            headers = BASE_HEADERS
            if mapping["cantidad"]:
                headers += ("cantidad",)
            if mapping["id_linea"]:
                headers += ("id_linea",)
            destination.mkdir(parents=True, exist_ok=True)
            for values in reader:
                if not any(value.strip() for value in values):
                    stats.blank_rows += 1
                    continue
                stats.input_rows += 1
                if len(values) > len(source_headers):
                    raise PreparationError("Un renglón tiene más campos que el encabezado. Revisa el separador y las comillas del archivo.", stats)
                if stream is None:
                    current_path = destination / f"ventas_preparadas_{run_id}_{len(stats.files) + 1:04d}.csv"
                    # Exclusive creation prevents overwriting even on a collision.
                    stream = current_path.open("x", encoding="utf-8-sig", newline="")
                    writer = csv.DictWriter(stream, fieldnames=headers, delimiter=";", lineterminator="\r\n")
                    writer.writeheader()
                writer.writerow(canonical_row(values, mapping, headers))
                current_rows += 1
                if current_rows >= rows_per_file:
                    finish_fragment()
            finish_fragment()
    except BaseException as error:
        cleanup_failed = False
        if stream is not None:
            try:
                stream.close()
            except OSError:
                pass
            finally:
                # Only our newly created incomplete fragment can be removed.
                if current_path is not None and current_path.parent.resolve() == destination:
                    try:
                        current_path.unlink(missing_ok=True)
                    except OSError:
                        cleanup_failed = True
        incomplete_warning = " Puede permanecer un fragmento incompleto en la carpeta de salida; no lo cargues." if cleanup_failed else ""
        if isinstance(error, PreparationError):
            if error.stats is None:
                error.stats = stats
            if incomplete_warning:
                error.args = (str(error) + incomplete_warning,)
            raise
        if isinstance(error, UnicodeError):
            raise PreparationError("Un carácter del archivo no corresponde a la codificación detectada. No se modificó el original." + incomplete_warning, stats) from error
        if isinstance(error, csv.Error):
            raise PreparationError("El CSV contiene comillas o campos mal formados. Los fragmentos completos se conservaron." + incomplete_warning, stats) from error
        if isinstance(error, OSError):
            raise PreparationError("No se pudo completar la lectura o escritura. Revisa permisos y espacio disponible. El original no se modificó." + incomplete_warning, stats) from error
        raise
    return stats


def _positive_rows(value: str) -> int:
    try:
        rows = int(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError("Escribe un número entero de filas.") from error
    if not 1 <= rows <= MAX_ROWS_PER_FILE:
        raise argparse.ArgumentTypeError(f"Elige entre 1 y {MAX_ROWS_PER_FILE} filas por archivo.")
    return rows


def _print_stats(stats: PreparationStats) -> None:
    # No client identifiers, product names, prices or row contents are printed.
    print(f"Filas leídas: {stats.input_rows}")
    print(f"Filas exportadas: {stats.output_rows}")
    print(f"Filas vacías omitidas: {stats.blank_rows}")
    print(f"Archivos creados: {len(stats.files)}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Prepara CSV históricos grandes para Granjita sin modificar el archivo original.")
    parser.add_argument("input", help="Ruta al CSV original.")
    parser.add_argument("--output-dir", required=True, help="Carpeta donde crear fragmentos nuevos.")
    parser.add_argument("--rows-per-file", type=_positive_rows, default=DEFAULT_ROWS_PER_FILE, help=f"Filas por fragmento (predeterminado: {DEFAULT_ROWS_PER_FILE}).")
    args = parser.parse_args(argv)
    try:
        stats = prepare_csv(args.input, args.output_dir, args.rows_per_file)
    except PreparationError as error:
        print(f"No se completó la preparación: {error}", file=sys.stderr)
        if error.stats:
            _print_stats(error.stats)
        return 2
    except KeyboardInterrupt:
        print("Preparación interrumpida. El archivo original no se modificó.", file=sys.stderr)
        return 130
    print("Preparación terminada. El archivo original no se modificó.")
    _print_stats(stats)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
