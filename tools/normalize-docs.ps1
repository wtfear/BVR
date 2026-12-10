# Slice 0.3 - Doc-layout normalization (git mv only; file contents are never changed).
# Idempotent: re-running after a successful run is a no-op.
# Usage (repo root):  powershell -NoProfile -File tools\normalize-docs.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

function Move-Tracked([string]$From, [string]$To) {
  if (-not (Test-Path -LiteralPath $From)) { Write-Host "skip (absent): $From"; return }
  $parent = Split-Path -Parent $To
  if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
  git mv -- $From $To
  if ($LASTEXITCODE -ne 0) { throw "git mv failed: $From -> $To" }
  Write-Host "moved: $From -> $To"
}

# README: case-only rename on case-insensitive NTFS needs a temporary name.
$rootReadme = Get-ChildItem -LiteralPath . -File | Where-Object { $_.Name -ceq 'readme.md' }
if ($rootReadme) {
  Move-Tracked 'readme.md' 'README.tmp.md'
  Move-Tracked 'README.tmp.md' 'README.md'
}

$map = [ordered]@{
  '01_prd.md'                                  = 'docs/01_PRD.md'
  '02_nfr_compliance.md'                       = 'docs/02_NFR_COMPLIANCE.md'
  '03_ui_ux_design_system.md'                  = 'docs/03_UI_UX_DESIGN_SYSTEM.md'
  '04_api_contracts.md'                        = 'docs/04_API_CONTRACTS.md'
  '05_devex_local_setup.md'                    = 'docs/05_DEVEX_LOCAL_SETUP.md'
  '06_deployment_secops_qa.md'                 = 'docs/06_DEPLOYMENT_SECOPS_QA.md'
  '07_launch_ops_legal_sops.md'                = 'docs/07_LAUNCH_OPS_LEGAL_SOPS.md'
  '08_stitch_ui_prompts.md'                    = 'docs/08_STITCH_UI_PROMPTS.md'
  'nagaraju_delivery_state_machines_v2_1_0.md' = 'docs/canonical/nagaraju_delivery_state_machines_v2_1_0.md'
  'nagaraju_system_architecture_v2_1_0.md'     = 'docs/canonical/nagaraju_system_architecture_v2_1_0.md'
}
foreach ($k in $map.Keys) { Move-Tracked $k $map[$k] }

# DX:L26-49 (05 section 3): superseded legacy + companion docs go to archive/.
foreach ($old in @(
  'nagaraju_direct_delivery_master_spec_v0_5.md',
  'nagaraju_restaurant_delivery_order_state_machines_v0_6_final.html',
  'nagaraju_delivery_state_machines_v1_0.md',
  'nagaraju_delivery_state_machines_v2_0.md',
  'nagaraju_system_architecture_v2_0.md',
  'nagaraju_delivery_state_machines_v2_0 (1).md',
  'nagaraju_system_architecture_v2_0 (1).md',
  'payment_integration_cashfree_gateway_architecture.md',
  'whatsapp_api.md'
)) {
  if (Test-Path -LiteralPath $old) {
    if (Test-Path -LiteralPath "archive/$old") { throw "archive/$old already exists; refusing to overwrite" }
    Move-Tracked $old "archive/$old"
  }
}

$canon = @(Get-ChildItem 'docs/canonical/*_v2_1_0.md')
if ($canon.Count -ne 2) { throw "expected 2 canonical v2.1.0 files in docs/canonical, found $($canon.Count)" }
git status --short
