$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$backendRoot = Join-Path $projectRoot 'quickdesk-backend'
$venvRoot = Join-Path $projectRoot '.venv'
$pythonPath = Join-Path $venvRoot 'Scripts\python.exe'

if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
    throw 'Node.js is required. Install the current Node.js LTS release, then run this setup again.'
}

if (-not (Test-Path -LiteralPath $pythonPath)) {
    $pythonLauncher = Get-Command py.exe -ErrorAction SilentlyContinue
    if ($null -eq $pythonLauncher) {
        $pythonLauncher = Get-Command python.exe -ErrorAction SilentlyContinue
    }
    if ($null -eq $pythonLauncher) {
        throw 'Python 3 is required. Install Python 3, enable "Add Python to PATH", then run this setup again.'
    }
    Write-Host 'Creating the private Python environment...'
    & $pythonLauncher.Source -m venv $venvRoot
}

Write-Host 'Installing the backend packages...'
& $pythonPath -m pip install -r (Join-Path $backendRoot 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'Backend package installation failed.' }

Write-Host 'Installing the web interface packages...'
Push-Location $projectRoot
try {
    & npm.cmd install
    if ($LASTEXITCODE -ne 0) { throw 'Frontend package installation failed.' }
}
finally {
    Pop-Location
}

$backendEnv = Join-Path $backendRoot '.env'
if (-not (Test-Path -LiteralPath $backendEnv)) {
    Copy-Item -LiteralPath (Join-Path $backendRoot '.env.example') -Destination $backendEnv
    Write-Host 'Created quickdesk-backend\.env. Add MongoDB plus an optional Groq or OpenAI key and email settings before presentation.'
}
$frontendEnv = Join-Path $projectRoot '.env.local'
if (-not (Test-Path -LiteralPath $frontendEnv)) {
    Copy-Item -LiteralPath (Join-Path $projectRoot '.env.example') -Destination $frontendEnv
}

Write-Host ''
Write-Host 'QuickDesk setup is complete.' -ForegroundColor Green
Write-Host 'Next: edit quickdesk-backend\.env, then run .\Start-QuickDesk.ps1'
