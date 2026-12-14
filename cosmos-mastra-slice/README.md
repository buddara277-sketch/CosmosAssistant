# Mastra dependency preflight

Проверки среды и цепочки поставки для интеграции Cosmos Mastra.

- Node.js >= 22.12
- npm >= 10
- Python >= 3.10 для gpt2giga
- Точные кандидаты зависимостей находятся в package.json.
- Перед установкой необходимо выполнить registry preflight и проверить provenance.
- Не создавать package-lock.json и не устанавливать пакеты, пока preflight не пройден и версии не проверены.

Команды в PowerShell:

```powershell
.scriptscheck-environment.ps1
npm run supply-chain:preflight
```

После ручной проверки метаданных и provenance можно сгенерировать lockfile с отключёнными lifecycle scripts, проверить его, установить через npm ci --ignore-scripts и выполнить npm audit signatures / npm audit.

Переменные GigaChat Proxy приведены в config/gpt2giga.env.example. Реальные credentials и API keys не добавлять в Git.
