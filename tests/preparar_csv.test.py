"""Synthetic fixtures only; never reads company source data."""

from __future__ import annotations

import csv
import hashlib
import importlib.util
from pathlib import Path
import shutil
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "preparar_csv.py"
SPEC = importlib.util.spec_from_file_location("granjita_preparar_csv", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class PrepararCSVTests(unittest.TestCase):
    def setUp(self):
        temp_root = Path(tempfile.gettempdir()).resolve()
        self.folder = Path(tempfile.mkdtemp(prefix="granjita-csv-test-", dir=temp_root)).resolve()
        self.assertEqual(self.folder.parent, temp_root)
        self.assertTrue(self.folder.name.startswith("granjita-csv-test-"))

    def tearDown(self):
        # Resolve and validate the complete cleanup target before recursion.
        target = self.folder.resolve()
        self.assertEqual(target.parent, Path(tempfile.gettempdir()).resolve())
        self.assertTrue(target.name.startswith("granjita-csv-test-"))
        shutil.rmtree(target)

    def read_rows(self, path):
        with path.open("r", encoding="utf-8-sig", newline="") as source:
            return list(csv.DictReader(source, delimiter=";"))

    def test_semicolon_aliases_splitting_and_variable_weight(self):
        source = self.folder / "historico.csv"
        source.write_text(
            "fecha_solo_dia;hora;sucursal_codigo;sucursal_nombre;producto;descripcion_sin_clasificacion;cantidad;um;importe;folio_nota_de_venta;cancelada;tipo_venta;cliente\n"
            "2025-01-02;08:30;001;Corralito;02001;Producto A;987,5;KG;1250,50;00010;No;Venta;Cliente que no debe exportarse\n"
            "2025-01-03;09:00;003;Calle 7;02001;Producto A;1;COMBO;5000;00011;No;Venta;Otro cliente\n",
            encoding="utf-8",
        )
        before = hashlib.sha256(source.read_bytes()).hexdigest()
        stats = MODULE.prepare_csv(source, self.folder / "salida", rows_per_file=1)
        self.assertEqual(stats.input_rows, 2)
        self.assertEqual(stats.output_rows, 2)
        self.assertEqual(len(stats.files), 2)
        first, second = (self.read_rows(path)[0] for path in stats.files)
        self.assertEqual(first["kilos"], "987,5")
        self.assertEqual(first["importe"], "1250,50")
        self.assertEqual(first["codigo"], "02001")
        self.assertEqual(first["folio"], "00010")
        self.assertEqual(first["sucursal"], "001")
        self.assertEqual(first["producto"], "Producto A")
        self.assertEqual(second["kilos"], "")
        self.assertEqual(second["cantidad"], "1")
        self.assertEqual(second["presentacion"], "COMBO")
        self.assertNotIn("cliente", first)
        self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), before)
        self.assertTrue(stats.files[0].read_bytes().startswith(b"\xef\xbb\xbf"))

    def test_comma_cp1252_and_quoted_multiline(self):
        source = self.folder / "legacy.csv"
        source.write_bytes(
            'Fecha,Hora,Almacén,SKU,Descripción,Kg,Importe,Unidad\r\n'
            '02/01/2025,10:15,Calle 7,ABC,"México, primera\r\nsegunda línea",12.5,"1.250,50",Caja\r\n'.encode("cp1252")
        )
        stats = MODULE.prepare_csv(source, self.folder / "preparados")
        row = self.read_rows(stats.files[0])[0]
        self.assertEqual(stats.encoding, "cp1252")
        self.assertEqual(stats.delimiter, ",")
        self.assertEqual(row["producto"], "México, primera\r\nsegunda línea")
        self.assertEqual(row["kilos"], "12.5")
        self.assertEqual(row["presentacion"], "Caja")
        self.assertEqual(row["importe"], "1.250,50")

    def test_tab_bom_explicit_kg_and_optional_line_id(self):
        source = self.folder / "tabulado.csv"
        source.write_text(
            "fecha\tsucursal\tcodigo\tproducto\tkilos\tcantidad\tum\timporte\tid_linea\n"
            "2026-01-02\t002\tE-10\tEjemplo\t950\t1\tCOMBO\t1000\t000003\n"
            "2026-01-03\t002\tE-10\tEjemplo\t\t1\tMESA\t1000\t000004\n",
            encoding="utf-8-sig",
        )
        stats = MODULE.prepare_csv(source, self.folder / "out")
        rows = self.read_rows(stats.files[0])
        self.assertEqual(stats.delimiter, "\t")
        self.assertEqual(rows[0]["kilos"], "950")
        self.assertEqual(rows[0]["id_linea"], "000003")
        self.assertEqual(rows[1]["kilos"], "")
        self.assertEqual(rows[1]["cantidad"], "1")

    def test_repeated_run_creates_new_files_without_overwriting(self):
        source = self.folder / "ventas.csv"
        source.write_text("fecha;sucursal;codigo;kilos;importe\n2025-01-01;001;A;10;100\n", encoding="utf-8")
        output = self.folder / "out"
        first = MODULE.prepare_csv(source, output)
        first_bytes = first.files[0].read_bytes()
        second = MODULE.prepare_csv(source, output)
        self.assertNotEqual(first.files[0], second.files[0])
        self.assertEqual(first.files[0].read_bytes(), first_bytes)
        self.assertEqual(len(list(output.glob("*.csv"))), 2)

    def test_quantity_kg_and_commercial_presentation_remain_distinct(self):
        source = self.folder / "unidad.csv"
        source.write_text(
            "fecha;sucursal;codigo;cantidad;um;presentacion\n"
            "2025-01-01;001;A;125,5;KG;Caja\n",
            encoding="utf-8",
        )
        stats = MODULE.prepare_csv(source, self.folder / "out")
        row = self.read_rows(stats.files[0])[0]
        self.assertEqual(row["kilos"], "125,5")
        self.assertEqual(row["presentacion"], "Caja")
        self.assertEqual(row["cantidad"], "125,5")

    def test_excel_separator_hint_is_not_treated_as_a_header(self):
        for index, delimiter in enumerate((";", ",", "\t")):
            with self.subTest(delimiter=delimiter):
                source = self.folder / f"excel_{index}.csv"
                source.write_text(
                    f"sep={delimiter}\n"
                    + delimiter.join(("fecha", "sucursal", "codigo", "kilos"))
                    + "\n"
                    + delimiter.join(("2025-01-02", "001", "A", "10"))
                    + "\n",
                    encoding="utf-8-sig",
                )
                stats = MODULE.prepare_csv(source, self.folder / f"out_{index}")
                self.assertEqual(stats.delimiter, delimiter)
                self.assertEqual(self.read_rows(stats.files[0])[0]["kilos"], "10")

    def test_malformed_csv_keeps_completed_fragments_only(self):
        source = self.folder / "incorrecto.csv"
        source.write_text('fecha;sucursal;codigo;kilos\n2025-01-01;001;A;10\n2025-01-02;001;B;20\n"sin cierre', encoding="utf-8")
        output = self.folder / "out"
        with self.assertRaises(MODULE.PreparationError) as raised:
            MODULE.prepare_csv(source, output, rows_per_file=1)
        self.assertEqual(raised.exception.stats.output_rows, 2)
        self.assertEqual(len(raised.exception.stats.files), 2)
        self.assertEqual(len(list(output.glob("*.csv"))), 2)
        self.assertEqual(source.read_text(encoding="utf-8").splitlines()[-1], '"sin cierre')


if __name__ == "__main__":
    unittest.main()
