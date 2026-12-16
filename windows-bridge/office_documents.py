#!/usr/bin/env python
"""Office document creation and extraction helpers for CosmosAssistant."""
import csv, json, sys
from pathlib import Path


def emit(data):
    print(json.dumps(data, ensure_ascii=False))


def text_lines(content):
    return [line.rstrip() for line in str(content or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")]


def create_document(p):
    path = Path(p["path"]); ext = path.suffix.lower()
    title = str(p.get("title") or "").strip()
    content = str(p.get("content") or "")
    if ext in (".txt", ".md"):
        path.write_text((title + "\n\n" if title else "") + content, encoding="utf-8")
    elif ext == ".docx":
        from docx import Document
        from docx.shared import Pt
        doc = Document()
        if title: doc.add_heading(title, 0)
        for line in text_lines(content):
            if line.startswith("### "): doc.add_heading(line[4:], 3)
            elif line.startswith("## "): doc.add_heading(line[3:], 2)
            elif line.startswith("# "): doc.add_heading(line[2:], 1)
            elif line.startswith("- "): doc.add_paragraph(line[2:], style="List Bullet")
            elif line.strip(): doc.add_paragraph(line)
            else: doc.add_paragraph("")
        doc.save(path)
    elif ext == ".odt":
        from odf.opendocument import OpenDocumentText
        from odf.text import P, H
        doc = OpenDocumentText()
        if title: doc.text.addElement(H(outlinelevel=1, text=title))
        for line in text_lines(content):
            if line.startswith("# "): doc.text.addElement(H(outlinelevel=1, text=line[2:]))
            elif line.startswith("## "): doc.text.addElement(H(outlinelevel=2, text=line[3:]))
            else: doc.text.addElement(P(text=line))
        doc.save(str(path))
    elif ext == ".rtf":
        def esc(s):
            out=[]
            for ch in s:
                n=ord(ch)
                if ch in "\\{}": out.append("\\"+ch)
                elif ch == "\n": out.append(r"\par ")
                elif n < 128: out.append(ch)
                else: out.append(r"\u"+str(n if n < 32768 else n-65536)+"?")
            return "".join(out)
        body = (esc(title) + r"\par\par " if title else "") + esc(content)
        path.write_text(r"{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\f0\fs22 " + body + "}", encoding="ascii", errors="strict")
    elif ext == ".pdf":
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
        from reportlab.lib.enums import TA_LEFT
        from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.ttfonts import TTFont
        import os
        candidates = [
            os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts", "arial.ttf"),
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
        ]
        font = next((f for f in candidates if os.path.isfile(f)), None)
        if font:
            pdfmetrics.registerFont(TTFont("CosmosUnicode", font)); face = "CosmosUnicode"
        else: face = "Helvetica"
        styles = getSampleStyleSheet()
        normal = ParagraphStyle("Cosmos", parent=styles["BodyText"], fontName=face, fontSize=10, leading=14)
        heading = ParagraphStyle("CosmosTitle", parent=styles["Title"], fontName=face)
        styles["Heading1"].fontName = face
        styles["Heading2"].fontName = face
        story=[]
        if title: story.extend([Paragraph(title.replace("&","&amp;").replace("<","&lt;"), heading), Spacer(1, 12)])
        for line in text_lines(content):
            safe=line.replace("&","&amp;").replace("<","&lt;").replace(">","&gt;")
            if line.startswith("# "): story.append(Paragraph(safe[2:], styles["Heading1"]))
            elif line.startswith("## "): story.append(Paragraph(safe[3:], styles["Heading2"]))
            elif line.startswith("- "): story.append(Paragraph("• " + safe[2:], normal))
            elif line.strip(): story.append(Paragraph(safe, normal))
            else: story.append(Spacer(1, 6))
        SimpleDocTemplate(str(path), pagesize=A4).build(story)
    else:
        raise ValueError("Неподдерживаемый формат документа.")
    if not path.is_file() or path.stat().st_size == 0: raise RuntimeError("Документ не создан.")
    emit({"success": True, "path": str(path), "bytes": path.stat().st_size, "format": ext})


def create_sheet(p):
    path=Path(p["path"]); ext=path.suffix.lower()
    headers=[str(x) for x in p.get("headers", [])]; rows=p.get("rows", [])
    if not headers or len(headers)>50 or len(rows)>10000: raise ValueError("Недопустимый размер таблицы.")
    if any(not isinstance(r,list) or len(r)!=len(headers) for r in rows): raise ValueError("Число ячеек в строках должно совпадать с заголовками.")
    if ext == ".csv":
        with path.open("w",encoding="utf-8-sig",newline="") as f:
            w=csv.writer(f); w.writerow(headers); w.writerows(rows)
    elif ext == ".xlsx":
        from openpyxl import Workbook, load_workbook
        from openpyxl.styles import Alignment, Font, PatternFill
        from openpyxl.utils import get_column_letter
        wb=Workbook(); ws=wb.active; ws.title=(str(p.get("sheetName") or "Лист1")[:31] or "Лист1")
        title=str(p.get("title") or "").strip()
        if title:
            ws.append([title])
            if len(headers)>1: ws.merge_cells(start_row=1,start_column=1,end_row=1,end_column=len(headers))
            ws["A1"].font=Font(bold=True,size=14); ws.append([""]); header_row=3
        else: header_row=1
        ws.append(headers)
        for c in ws[header_row]:
            c.font=Font(bold=True,color="FFFFFF"); c.fill=PatternFill("solid",fgColor="244062"); c.alignment=Alignment(horizontal="center",wrap_text=True)
        for row in rows:
            ws.append([v if isinstance(v,(int,float,bool)) or v is None else str(v) for v in row])
            for c in ws[ws.max_row]:
                if isinstance(c.value,str): c.data_type="s"
        ws.freeze_panes=f"A{header_row+1}"
        ws.auto_filter.ref=f"A{header_row}:{get_column_letter(len(headers))}{header_row+len(rows)}"
        for i,h in enumerate(headers,1):
            ws.column_dimensions[get_column_letter(i)].width=min(60,max(12,len(h)+2))
        wb.save(path); wb.close()
        check=load_workbook(path,read_only=True,data_only=True)
        try:
            sh=check[ws.title]
            if [sh.cell(header_row,c).value for c in range(1,len(headers)+1)] != headers: raise RuntimeError("Проверка XLSX не пройдена.")
        finally: check.close()
    elif ext == ".ods":
        from odf.opendocument import OpenDocumentSpreadsheet
        from odf.table import Table, TableRow, TableCell
        from odf.text import P
        doc=OpenDocumentSpreadsheet(); sheet=Table(name=str(p.get("sheetName") or "Лист1")[:31]); doc.spreadsheet.addElement(sheet)
        for row in [headers]+rows:
            tr=TableRow()
            for value in row:
                cell=TableCell(valuetype="string"); cell.addElement(P(text="" if value is None else str(value))); tr.addElement(cell)
            sheet.addElement(tr)
        doc.save(str(path))
    else: raise ValueError("Неподдерживаемый формат таблицы.")
    if not path.is_file() or path.stat().st_size==0: raise RuntimeError("Таблица не создана.")
    emit({"success":True,"path":str(path),"bytes":path.stat().st_size,"rows":len(rows),"columns":len(headers),"format":ext,"verified":True})


def create_slides(p):
    path=Path(p["path"]); ext=path.suffix.lower(); slides=p.get("slides",[])
    if not slides or len(slides)>30: raise ValueError("Презентация должна содержать от 1 до 30 слайдов.")
    if ext == ".pptx":
        from pptx import Presentation
        from pptx.util import Inches, Pt
        prs=Presentation(); first=prs.slides.add_slide(prs.slide_layouts[0]); first.shapes.title.text=str(p.get("title") or "Презентация")
        if len(first.placeholders)>1: first.placeholders[1].text="Подготовлено CosmosAssistant"
        for item in slides:
            slide=prs.slides.add_slide(prs.slide_layouts[1]); slide.shapes.title.text=str(item.get("title") or "")
            slide.placeholders[1].text=str(item.get("body") or "")
        prs.save(path)
    elif ext == ".odp":
        from odf.opendocument import OpenDocumentPresentation
        from odf.draw import Page, Frame, TextBox
        from odf.text import P
        doc=OpenDocumentPresentation()
        allslides=[{"title":p.get("title") or "Презентация","body":"Подготовлено CosmosAssistant"}]+slides
        for item in allslides:
            page=Page(); frame=Frame(width="25cm",height="15cm",x="1cm",y="1cm")
            box=TextBox()
            box.addElement(P(text=str(item.get("title") or "")))
            for line in text_lines(item.get("body") or ""): box.addElement(P(text=line))
            frame.addElement(box); page.addElement(frame); doc.presentation.addElement(page)
        doc.save(str(path))
    else: raise ValueError("Неподдерживаемый формат презентации.")
    if not path.is_file() or path.stat().st_size==0: raise RuntimeError("Презентация не создана.")
    emit({"success":True,"path":str(path),"bytes":path.stat().st_size,"slides":len(slides),"format":ext})


def read_file(p):
    path=Path(p["path"]); ext=path.suffix.lower()
    if ext in (".txt",".md",".csv",".json",".log",".html",".htm",".js",".ts",".css",".xml",".yaml",".yml",".rtf"):
        data=path.read_text(encoding="utf-8-sig",errors="replace")[:45000]
    elif ext == ".docx":
        from docx import Document
        d=Document(path); data="\n".join(x.text for x in d.paragraphs)
        for table in d.tables:
            data += "\n" + "\n".join(" | ".join(c.text for c in row.cells) for row in table.rows)
    elif ext == ".odt":
        from odf.opendocument import load
        from odf import text
        from odf.teletype import extractText
        d=load(str(path)); data="\n".join(extractText(x) for x in d.getElementsByType(text.P))
    elif ext == ".pdf":
        from pypdf import PdfReader
        reader=PdfReader(str(path)); data="\n".join(page.extract_text() or "" for page in reader.pages[:100])
    elif ext == ".xlsx":
        from openpyxl import load_workbook
        wb=load_workbook(path,read_only=True,data_only=True); parts=[]
        for ws in wb.worksheets:
            parts.append("ЛИСТ "+ws.title)
            for row in ws.iter_rows(max_row=200,max_col=30,values_only=True):
                vals=[str(v) for v in row if v is not None and str(v).strip()]
                if vals: parts.append(" | ".join(vals))
        wb.close(); data="\n".join(parts)
    elif ext == ".ods":
        from odf.opendocument import load
        from odf.table import Table,TableRow,TableCell
        from odf.text import P
        from odf.teletype import extractText
        d=load(str(path)); parts=[]
        for table in d.spreadsheet.getElementsByType(Table):
            parts.append("ЛИСТ "+table.getAttribute("name"))
            for row in table.getElementsByType(TableRow):
                vals=[]
                for cell in row.getElementsByType(TableCell):
                    vals.extend(extractText(x) for x in cell.getElementsByType(P))
                if any(vals): parts.append(" | ".join(vals))
        data="\n".join(parts)
    elif ext == ".pptx":
        from pptx import Presentation
        prs=Presentation(path); parts=[]
        for i,slide in enumerate(prs.slides,1):
            parts.append("СЛАЙД "+str(i))
            for shape in slide.shapes:
                if getattr(shape,"has_text_frame",False): parts.append(shape.text)
        data="\n".join(parts)
    elif ext == ".odp":
        from odf.opendocument import load
        from odf.draw import Page
        from odf.text import P
        from odf.teletype import extractText
        d=load(str(path)); data="\n".join(extractText(x) for x in d.getElementsByType(P))
    else: raise ValueError("Формат чтения не поддерживается этим модулем.")
    emit({"success":True,"path":str(path),"content":data[:45000],"format":ext})


def main():
    if len(sys.argv)!=3: raise ValueError("Usage: office_documents.py <action> <payload.json>")
    action=sys.argv[1]; p=json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
    if action=="document": create_document(p)
    elif action=="spreadsheet": create_sheet(p)
    elif action=="presentation": create_slides(p)
    elif action=="read": read_file(p)
    else: raise ValueError("Unsupported action: "+action)


if __name__=="__main__":
    try: main()
    except Exception as e: emit({"success":False,"error":str(e),"type":type(e).__name__}); sys.exit(1)
