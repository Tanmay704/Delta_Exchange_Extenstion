$ErrorActionPreference = 'Stop'

Write-Host 'Installing project dependencies...' -ForegroundColor Cyan
npm install
if ($LASTEXITCODE -ne 0) { throw 'npm install failed.' }

Write-Host 'Running TypeScript validation and Vite build...' -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) { throw 'npm run build failed.' }

Write-Host 'Running unit tests...' -ForegroundColor Cyan
npm test
if ($LASTEXITCODE -ne 0) { throw 'npm test failed.' }

Write-Host ''
Write-Host 'Build and tests passed.' -ForegroundColor Green
Write-Host 'Load the unpacked extension from:'
Write-Host (Join-Path $PSScriptRoot 'dist') -ForegroundColor Yellow
