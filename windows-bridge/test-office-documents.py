import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

SCRIPT = Path(__file__).with_name("office_documents.py")
def run(action, payload):
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", suffix=".json", delete=False) as f:
        json.dump(payload, f, ensure_ascii=False)
        name = f.name
    try:
        p = subprocess.run([sys.executable, str(SCRIPT), action, name], capture_output=True, text=True, encoding="utf-8")
        if p.returncode:
            raise AssertionError(p.stderr + "\n" + p.stdout)
        result = json.loads(p.stdout.strip().splitlines()[-1])
        assert result.get("success") is True, result
        return result
    finally:
        os.unlink(name)

with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    document_payload = {"title":"Cosmos Office test","content":"# Заголовок\nПроверка формата.\n- Первый пункт"}
    for ext in (".docx", ".odt", ".rtf", ".pdf", ".txt", ".md"):
        path = root / ("document" + ext)
        run("document", {**document_payload, "path":str(path)})
        assert path.is_file() and path.stat().st_size > 0
        if ext not in (".rtf",):
            read = run("read", {"path":str(path)})
            assert "Проверка" in read["content"], (ext, read)
    table_payload = {"headers":["Название","Количество"],"rows":[["Товар",12],["Тест",3]],"sheetName":"Данные"}
    for ext in (".xlsx", ".ods", ".csv"):
        path = root / ("table" + ext)
        run("spreadsheet", {**table_payload, "path":str(path)})
        assert path.is_file() and path.stat().st_size > 0
        read = run("read", {"path":str(path)})
        assert "Товар" in read["content"], (ext, read)
    slide_payload = {"title":"Cosmos presentation","slides":[{"title":"Первый слайд","body":"Проверка презентации"}]}
    for ext in (".pptx", ".odp"):
        path = root / ("slides" + ext)
        run("presentation", {**slide_payload, "path":str(path)})
        assert path.is_file() and path.stat().st_size > 0
        read = run("read", {"path":str(path)})
        assert "Проверка презентации" in read["content"], (ext, read)
print("Office format smoke tests passed.")
