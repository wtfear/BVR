# Slice 0.10 - Windows workstation preflight (N-29). ASCII-only for PowerShell 5.1.
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File tools\preflight.ps1 [-Slice 1] [-Strict]
#   Informational by default (exit 0). With -Strict, exits 1 if anything REQUIRED for -Slice is missing.
param(
  [int]$Slice = 0,
  [switch]$Strict
)
$ErrorActionPreference = 'Continue'
$rows = New-Object System.Collections.Generic.List[object]
function Add-Row([string]$Check, [string]$Status, [string]$Detail, [int]$NeededBy) {
  $rows.Add([pscustomobject]@{ Check = $Check; Status = $Status; NeededBy = "Slice $NeededBy"; Detail = $Detail })
}
function Get-ToolVersion([string]$Exe, [string[]]$VersionArgs) {
  $cmd = Get-Command $Exe -ErrorAction SilentlyContinue
  if (-not $cmd) { return $null }
  try { $out = & $Exe @VersionArgs 2>$null | Select-Object -First 1; return [string]$out } catch { return $null }
}
function Test-MinVersion([string]$Text, [string]$Min) {
  $m = [regex]::Match($Text, '(\d+)\.(\d+)(?:\.(\d+))?')
  if (-not $m.Success) { return $false }
  $have = [version]("{0}.{1}.{2}" -f $m.Groups[1].Value, $m.Groups[2].Value, ($(if ($m.Groups[3].Success) { $m.Groups[3].Value } else { '0' })))
  return $have -ge [version]$Min
}

# --- toolchain ---
$node = Get-ToolVersion 'node' @('--version')
if ($node -and (Test-MinVersion $node '24.11.0') -and -not (Test-MinVersion $node '25.0.0')) { Add-Row 'node >=24.11 <25' 'PASS' $node 0 }
else { Add-Row 'node >=24.11 <25' 'FAIL' ("found: " + $node) 0 }

$pnpm = Get-ToolVersion 'pnpm' @('--version')
if ($pnpm -eq '12.21.0') { Add-Row 'pnpm 12.21.0 (packageManager pin)' 'PASS' $pnpm 0 }
elseif ($pnpm) { Add-Row 'pnpm 12.21.0 (packageManager pin)' 'WARN' ("found " + $pnpm + "; pnpm will switch to the pinned version") 0 }
else { Add-Row 'pnpm 12.21.0 (packageManager pin)' 'FAIL' 'not found' 0 }

$git = Get-ToolVersion 'git' @('--version')
if ($git) { Add-Row 'git' 'PASS' $git 0 } else { Add-Row 'git' 'FAIL' 'not found' 0 }
$autocrlf = (& git config --get core.autocrlf 2>$null)
if ($autocrlf -eq 'true') { Add-Row 'git core.autocrlf' 'WARN' 'true (harmless: .gitattributes forces LF; set false in this repo to avoid noise)' 0 }
else { Add-Row 'git core.autocrlf' 'PASS' ("'" + $autocrlf + "'") 0 }

$docker = Get-ToolVersion 'docker' @('--version')
if ($docker) { Add-Row 'docker CLI' 'PASS' $docker 1 } else { Add-Row 'docker CLI' 'FAIL' 'not found (install Docker Desktop, WSL2 backend)' 1 }
$daemon = $null
if ($docker) {
  $daemon = & docker info --format '{{.ServerVersion}} {{.OSType}}' 2>$null
  if ($LASTEXITCODE -eq 0 -and $daemon) { Add-Row 'docker daemon reachable' 'PASS' $daemon 1 }
  else { Add-Row 'docker daemon reachable' 'FAIL' 'not running: start Docker Desktop (B-09 / BD-09)' 1 }
}

$go = Get-ToolVersion 'go' @('version')
if ($go -and (Test-MinVersion ($go -replace '^go version go', '') '1.23.0')) { Add-Row 'go (current stable)' 'PASS' $go 3 }
else { Add-Row 'go (current stable)' 'FAIL' ("not installed / too old: " + $go + " (needed before Slice 3)") 3 }

# --- ports (dev stack) ---
# String keys on purpose: an [ordered] dictionary indexed with an [int] is POSITIONAL in PowerShell.
$ports = [ordered]@{ '3000' = 'api'; '5173' = 'vite'; '5432' = 'postgres (BVR_PG_PORT)'; '9100' = 'mock COUNTER_BILL'; '9101' = 'mock KITCHEN_KOT'; '9191' = 'print-agent loopback'; '9199' = 'mock-printer UI' }
$excluded = @()
$netsh = & netsh int ipv4 show excludedportrange protocol=tcp 2>$null
foreach ($line in $netsh) {
  $m = [regex]::Match([string]$line, '^\s*(\d+)\s+(\d+)')
  if ($m.Success) { $excluded += ,@([int]$m.Groups[1].Value, [int]$m.Groups[2].Value) }
}
foreach ($key in $ports.Keys) {
  $p = [int]$key
  $need = if ($p -eq 5432) { 1 } elseif ($p -eq 3000) { 2 } else { 3 }
  $hit = $excluded | Where-Object { $p -ge $_[0] -and $p -le $_[1] }
  if ($hit) { Add-Row ("port " + $p + " (" + $ports[$key] + ")") 'FAIL' ("inside Hyper-V/WinNAT excluded range " + $hit[0] + "-" + $hit[1]) $need; continue }
  $listen = Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($listen) {
    $proc = (Get-Process -Id $listen.OwningProcess -ErrorAction SilentlyContinue).ProcessName
    Add-Row ("port " + $p + " (" + $ports[$key] + ")") 'WARN' ("in use by " + $proc + " (pid " + $listen.OwningProcess + ")") $need
  } else { Add-Row ("port " + $p + " (" + $ports[$key] + ")") 'PASS' 'free' $need }
}

$rows | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
$blocking = @($rows | Where-Object { $_.Status -eq 'FAIL' -and [int]($_.NeededBy -replace 'Slice ', '') -le $Slice })
$later = @($rows | Where-Object { $_.Status -eq 'FAIL' -and [int]($_.NeededBy -replace 'Slice ', '') -gt $Slice })
Write-Host ("preflight: {0} check(s); {1} FAIL needed by Slice <= {2}; {3} FAIL needed later" -f $rows.Count, $blocking.Count, $Slice, $later.Count)
if ($Strict -and $blocking.Count -gt 0) { exit 1 }
exit 0
