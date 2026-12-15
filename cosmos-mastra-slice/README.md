# Mastra dependency preflight

Проверки среды и цепочки поставки для интеграции Cosmos Mastra.

- Node.js >= 22.12
- npm >= 10
- Python >= 3.10 для gpt2giga
- Точные кандидаты зависимостей находятся в package.json.
- Перед установкой необходимо выполнить registry preflight и проверить provenance.
- Архив намеренно не содержит `package-lock.json`: он создаётся локально только после registry preflight, затем сверяется с точными прямыми версиями и проверяется по provenance.

Команды в PowerShell из корня репозитория:

```powershell
Set-Location .\cosmos-mastra-slice
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\check-environment.ps1
npm run supply-chain:preflight
```

После проверки registry metadata выполни подготовку lock-файла и установку строго в каталоге интеграции:

```powershell
Set-Location ..\cosmos-mastra-bridge-integration
npm install --package-lock-only --ignore-scripts
Set-Location ..\cosmos-mastra-slice
npm run supply-chain:verify-lock
Set-Location ..\cosmos-mastra-bridge-integration
npm ci --ignore-scripts
npm audit signatures
npm audit
npm run check
```

`npm audit signatures` проверяет подписи и доступные attestations установленных пакетов. Продолжать запуск стека следует только при успешной проверке подписей и отсутствии известных уязвимостей в `npm audit`. Не использовать `npm audit fix --force`: версии зависимостей меняются только согласованным обновлением manifest и lock-файла.

Переменные GigaChat Proxy приведены в config/gpt2giga.env.example. Реальные credentials и API keys не добавлять в Git.
