<#
.SYNOPSIS
  Builds the folder to copy onto the USB stick for the Counter PC (Part A of
  docs/ops/CONNECT_PRINTERS_STEP_BY_STEP.md). Run on YOUR PC, in the BVR folder; needs Go.

  Output (default dist\counter-usb, git-ignored):
    nagaraju-print-agent.exe   the print agent (64-bit Windows, no install needed)
    install-agent.ps1          the Counter PC installer
    SHA256SUMS.txt             to check the copy on the Counter PC (Get-FileHash)
    README.txt                 which guide to follow

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File infra\counter\build-usb.ps1
#>
param([string] $OutDir = '')

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not $OutDir) { $OutDir = Join-Path $repo 'dist\counter-usb' }
if (-not (Get-Command go -ErrorAction SilentlyContinue)) { throw 'Go is not installed on this PC (needed only here, never on the Counter PC).' }

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$exe = Join-Path $OutDir 'nagaraju-print-agent.exe'

Write-Host "==> Building $exe"
$env:CGO_ENABLED = '0'
$env:GOOS = 'windows'
$env:GOARCH = 'amd64'
& go -C (Join-Path $repo 'apps\print-agent') build -trimpath -o $exe ./cmd/agent
if ($LASTEXITCODE -ne 0) { throw 'go build failed' }

$version = (& $exe --version | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or -not $version) { throw "$exe --version failed" }

Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'install-agent.ps1') -Destination $OutDir -Force

$sums = foreach ($name in @('nagaraju-print-agent.exe', 'install-agent.ps1')) {
    $h = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $OutDir $name)).Hash.ToLower()
    "$h  $name"
}
[IO.File]::WriteAllText((Join-Path $OutDir 'SHA256SUMS.txt'), (($sums -join "`r`n") + "`r`n"), (New-Object Text.ASCIIEncoding))

$commit = (& git -C $repo rev-parse --short HEAD 2>$null | Out-String).Trim()
$readme = @"
Nagaraju print agent - Counter PC USB folder
Built $(Get-Date -Format 'yyyy-MM-dd HH:mm') from commit $commit, agent version $version.

Copy this whole folder to C:\Setup on the Counter PC.
1. First set up the Counter PC:  docs/ops/COUNTER_SETUP_STEP_BY_STEP.md
2. Then connect the printers:    docs/ops/CONNECT_PRINTERS_STEP_BY_STEP.md

Nothing else from the BVR folder goes to the restaurant. The Counter PC needs no Go, Node, Git or source code.
Check the copy on the Counter PC (the hash must match SHA256SUMS.txt):
  Get-FileHash C:\Setup\nagaraju-print-agent.exe
"@
[IO.File]::WriteAllText((Join-Path $OutDir 'README.txt'), ($readme -replace "`r?`n", "`r`n"), (New-Object Text.ASCIIEncoding))

Write-Host ''
Write-Host "Ready: $OutDir"
Get-ChildItem -LiteralPath $OutDir | ForEach-Object { Write-Host ("  {0,-26} {1,10:N0} bytes" -f $_.Name, $_.Length) }
Write-Host "Agent version: $version"
