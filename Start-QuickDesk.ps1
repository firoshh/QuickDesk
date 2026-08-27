$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$backendRoot = Join-Path $projectRoot 'quickdesk-backend'
$pythonPath = Join-Path $projectRoot '.venv\Scripts\python.exe'
$nodeModules = Join-Path $projectRoot 'node_modules'

if (-not (Test-Path -LiteralPath $pythonPath)) {
    throw 'Python environment not found. Create .venv and install quickdesk-backend\requirements.txt first.'
}
if (-not (Test-Path -LiteralPath $nodeModules)) {
    throw 'Frontend packages are missing. Run npm install first.'
}

$backendProcess = Start-Process -FilePath $pythonPath -ArgumentList 'main.py' -WorkingDirectory $backendRoot -WindowStyle Hidden -PassThru
try {
    $health = $null
    for ($attempt = 1; $attempt -le 24; $attempt++) {
        if ($backendProcess.HasExited) {
            throw 'The QuickDesk backend stopped during startup. Run .\Test-QuickDesk.ps1 to check the installation.'
        }
        try {
            $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/health' -TimeoutSec 2
            break
        }
        catch {
            Start-Sleep -Milliseconds 500
        }
    }
    if ($null -eq $health) {
        throw 'QuickDesk could not start the backend within 12 seconds. Check quickdesk-backend\.env and try again.'
    }
    Write-Host "QuickDesk backend: $($health.status); database: $($health.database); AI: $($health.aiProvider) / $($health.aiModel)"
    if ($health.database -ne 'connected') {
        Write-Warning 'MongoDB is not connected, so QuickDesk is using non-persistent demo data. See README.md for Atlas setup.'
    }
    Write-Host 'Starting the web interface at http://localhost:3000 ...'
    & npm.cmd start
}
finally {
    if ($null -ne $backendProcess -and -not $backendProcess.HasExited) {
        Stop-Process -Id $backendProcess.Id
    }
}
