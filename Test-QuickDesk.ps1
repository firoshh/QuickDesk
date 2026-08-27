$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$pythonPath = Join-Path $projectRoot '.venv\Scripts\python.exe'

if (-not (Test-Path -LiteralPath $pythonPath)) {
    throw 'QuickDesk is not set up yet. Run .\Setup-QuickDesk.ps1 first.'
}

Write-Host '1/3 Checking the backend...'
Push-Location (Join-Path $projectRoot 'quickdesk-backend')
try {
    & $pythonPath -m pytest -q
    if ($LASTEXITCODE -ne 0) { throw 'Backend tests failed.' }
}
finally { Pop-Location }

Write-Host '2/3 Checking the web interface...'
Push-Location $projectRoot
try {
    & npm.cmd test -- --watchAll=false
    if ($LASTEXITCODE -ne 0) { throw 'Frontend tests failed.' }
    Write-Host '3/3 Creating the production build...'
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Production build failed.' }
}
finally { Pop-Location }

Write-Host 'All QuickDesk checks passed.' -ForegroundColor Green
