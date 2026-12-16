#!/usr/bin/env python
"""Create and verify XLSX workbooks for CosmosAssistant."""
import json
import sys
from pathlib import Path


def emit(data):
    print(json.dumps(data, ensure_ascii=False))


def create_xlsx(payload):
    from openpyxl import Workbook, load_workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    target = Path(payload["path"])
    headers = [str(value) for value in payload["headers"]]
    rows = payload["rows"]
    if not headers or len(headers) > 50:
        raise ValueError("Таблица должна содержать от 1 до 50 колонок.")
    if len(rows) > 10000:
        raise ValueError("Таблица не должна содержать более 10000 строк.")
    if any(not isinstance(row, list) or len(row) != len(headers) for row in rows):
        raise ValueError("Каждая строка должна содержать столько же ячеек, сколько заголовков.")

    target.parent.mkdir(parents=True, exist_ok=True)
    workbook = Workbook()
    sheet_name = str(payload.get("sheetName") or "Лист1").strip()[:31] or "Лист1"
    for char in '[]:*?/\\':
        sheet_name = sheet_name.replace(char, "_")
    ws = workbook.active
    ws.title = sheet_name

    title = str(payload.get("title") or "").strip()
    if title:
        ws.append([title])
        if len(headers) > 1:
            ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=len(headers))
        ws["A1"].font = Font(bold=True, size=14)
        ws["A1"].alignment = Alignment(vertical="center")
        ws.row_dimensions[1].height = 24
        ws.append([""])
        header_row = 3
    else:
        header_row = 1

    ws.append(headers)
    for cell in ws[header_row]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="244062")
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

    def cell_value(value):
        if value is None:
            return ""
        if isinstance(value, (int, float, bool)):
            return value
        return str(value)

    for values in rows:
        ws.append([cell_value(value) for value in values])
        # Treat user-provided strings as text, never as executable Excel formulas.
        for cell in ws[ws.max_row]:
            if isinstance(cell.value, str):
                cell.data_type = "s"

    ws.freeze_panes = f"A{header_row + 1}"
    ws.auto_filter.ref = f"A{header_row}:{get_column_letter(len(headers))}{header_row + len(rows)}"
    for col_index, header in enumerate(headers, 1):
        values = [header] + [str(row[col_index - 1] if row[col_index - 1] is not None else "") for row in rows]
        width = min(60, max(12, max((len(value) for value in values), default=12) + 2))
        ws.column_dimensions[get_column_letter(col_index)].width = width

    workbook.save(target)
    workbook.close()

    check = load_workbook(target, read_only=True, data_only=True)
    try:
        checked = check[sheet_name]
        actual_headers = [checked.cell(header_row, col).value for col in range(1, len(headers) + 1)]
        values_match = actual_headers == headers
        if values_match:
            for row_index, expected in enumerate(rows, header_row + 1):
                actual = [checked.cell(row_index, col).value for col in range(1, len(headers) + 1)]
                wanted = [cell_value(value) for value in expected]
                if actual != wanted:
                    values_match = False
                    break
        verified = bool(target.is_file() and target.stat().st_size > 0 and values_match)
        result = {
            "success": verified,
            "verified": verified,
            "path": str(target),
            "bytes": target.stat().st_size if target.exists() else 0,
            "sheet": sheet_name,
            "rows": len(rows),
            "columns": len(headers),
        }
    finally:
        check.close()
    if not result["verified"]:
        raise RuntimeError("Проверка XLSX после сохранения не пройдена.")
    emit(result)


def read_xlsx(payload):
    from openpyxl import load_workbook

    target = Path(payload["path"])
    workbook = load_workbook(target, read_only=True, data_only=True)
    try:
        parts = []
        for worksheet in workbook.worksheets:
            parts.append("ЛИСТ " + worksheet.title)
            for row in worksheet.iter_rows(max_row=200, max_col=30, values_only=True):
                values = [str(value) for value in row if value is not None and str(value).strip()]
                if values:
                    parts.append(" | ".join(values))
        emit({"success": True, "path": str(target), "content": "\n".join(parts)[:45000]})
    finally:
        workbook.close()


def main():
    if len(sys.argv) != 3:
        raise ValueError("Usage: office_documents.py <xlsx|read_xlsx> <payload.json>")
    action, payload_path = sys.argv[1], Path(sys.argv[2])
    payload = json.loads(payload_path.read_text(encoding="utf-8"))
    if action == "xlsx":
        create_xlsx(payload)
    elif action == "read_xlsx":
        read_xlsx(payload)
    else:
        raise ValueError("Unsupported action: " + action)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        emit({"success": False, "error": str(exc), "type": type(exc).__name__})
        sys.exit(1)
