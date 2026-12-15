#!/usr/bin/env python
"""Create and verify DOCX/XLSX files for CosmosAssistant."""
import json
import re
import sys
from pathlib import Path


def emit(data):
    print(json.dumps(data, ensure_ascii=False))


def split_md_row(line):
    value = line.strip().strip("|")
    return [cell.strip() for cell in value.split("|")]


def create_docx(payload):
    from docx import Document
    from docx.shared import Pt

    target = Path(payload["path"])
    target.parent.mkdir(parents=True, exist_ok=True)
    doc = Document()
    title = str(payload.get("title") or "").strip()
    if title:
        doc.add_heading(title, level=0)

    lines = str(payload.get("content") or "").splitlines()
    i = 0
    while i < len(lines):
        line = lines[i].strip()
        if not line:
            i += 1
            continue
        if "|" in line and i + 1 < len(lines) and re.fullmatch(r"[|\s:—-]+", lines[i + 1].strip()):
            headers = split_md_row(line)
            i += 2
            data_rows = []
            while i < len(lines) and "|" in lines[i]:
                data_rows.append(split_md_row(lines[i]))
                i += 1
            table = doc.add_table(rows=1, cols=len(headers))
            table.style = "Table Grid"
            for col, value in enumerate(headers):
                cell = table.rows[0].cells[col]
                cell.text = value
                for run in cell.paragraphs[0].runs:
                    run.bold = True
            for values in data_rows:
                cells = table.add_row().cells
                for col in range(len(headers)):
                    cells[col].text = values[col] if col < len(values) else ""
            continue
        if line.startswith("### "):
            doc.add_heading(line[4:], level=3)
        elif line.startswith("## "):
            doc.add_heading(line[3:], level=2)
        elif line.startswith("# "):
            doc.add_heading(line[2:], level=1)
        elif re.match(r"^[-*] ", line):
            doc.add_paragraph(line[2:], style="List Bullet")
        elif re.match(r"^\d+[.)] ", line):
            doc.add_paragraph(re.sub(r"^\d+[.)] ", "", line), style="List Number")
        else:
            doc.add_paragraph(line)
        i += 1

    normal = doc.styles["Normal"]
    normal.font.name = "Arial"
    normal.font.size = Pt(10)
    doc.save(target)

    check = Document(target)
    table_rows = sum(len(table.rows) for table in check.tables)
    verified = target.is_file() and target.stat().st_size > 0 and len(check.paragraphs) + table_rows > 0
    emit({"success": True, "verified": verified, "path": str(target), "bytes": target.stat().st_size,
          "paragraphs": len(check.paragraphs), "tables": len(check.tables), "tableRows": table_rows})


def create_xlsx(payload):
    from openpyxl import Workbook, load_workbook
    from openpyxl.styles import Font, PatternFill, Alignment
    from openpyxl.utils import get_column_letter

    target = Path(payload["path"])
    target.parent.mkdir(parents=True, exist_ok=True)
    headers = [str(x) for x in payload["headers"]]
    rows = payload["rows"]
    wb = Workbook()
    ws = wb.active
    ws.title = (str(payload.get("sheetName") or "Лист1")[:31] or "Лист1")
    title = str(payload.get("title") or "").strip()
    if title:
        ws.append([title])
        ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=len(headers))
        ws["A1"].font = Font(bold=True, size=14)
        ws["A1"].alignment = Alignment(vertical="center")
        ws.row_dimensions[1].height = 24
        header_row = 3
        ws.append([])
        ws.append(headers)
    else:
        header_row = 1
        ws.append(headers)
    for cell in ws[header_row]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="244062")
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    for row in rows:
        ws.append([str(value) for value in row])
    ws.freeze_panes = f"A{header_row + 1}"
    ws.auto_filter.ref = f"A{header_row}:{get_column_letter(len(headers))}{header_row + len(rows)}"
    for col_index, header in enumerate(headers, 1):
        values = [header] + [str(row[col_index - 1] if col_index - 1 < len(row) else "") for row in rows]
        width = min(60, max(12, max((len(v) for v in values), default=12) + 2))
        ws.column_dimensions[get_column_letter(col_index)].width = width
    wb.save(target)

    check = load_workbook(target, read_only=True, data_only=True)
    checked = check[ws.title]
    verified = checked.max_row >= header_row + len(rows) and checked.max_column == len(headers)
    result = {"success": True, "verified": bool(verified), "path": str(target), "bytes": target.stat().st_size,
              "sheet": ws.title, "rows": len(rows), "columns": len(headers)}
    check.close()
    emit(result)



def read_docx(payload):
    from docx import Document
    doc = Document(payload["path"])
    parts = [p.text for p in doc.paragraphs if p.text.strip()]
    for table in doc.tables:
        for row in table.rows:
            parts.append(" | ".join(cell.text.strip() for cell in row.cells))
    emit({"success": True, "path": payload["path"], "content": "\\n".join(parts)[:45000]})


def read_xlsx(payload):
    from openpyxl import load_workbook
    wb = load_workbook(payload["path"], read_only=True, data_only=True)
    parts = []
    for ws in wb.worksheets:
        parts.append("ЛИСТ " + ws.title)
        for row in ws.iter_rows(max_row=200, max_col=30, values_only=True):
            values = [str(value) for value in row if value is not None and str(value).strip()]
            if values:
                parts.append(" | ".join(values))
    wb.close()
    emit({"success": True, "path": payload["path"], "content": "\\n".join(parts)[:45000]})


def main():
    if len(sys.argv) != 3:
        raise ValueError("Usage: office_documents.py <docx|xlsx> <payload.json>")
    action, payload_path = sys.argv[1], Path(sys.argv[2])
    payload = json.loads(payload_path.read_text(encoding="utf-8"))
    if action == "docx":
        create_docx(payload)
    elif action == "xlsx":
        create_xlsx(payload)
    elif action == "read_docx":
        read_docx(payload)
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
