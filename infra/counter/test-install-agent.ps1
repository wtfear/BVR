<#
.SYNOPSIS
  CI test for install-agent.ps1 -Machine (Slice 4.9, BD-119; SLICE_4_PLAN 4.9: "run on a Windows CI runner up to the
  Task Scheduler step"). Needs an administrator shell; creates and deletes a throwaway local user, folders under
  C:\bvr-ci and a scheduled task. Refuses to run outside CI so it never touches a real Counter PC.

  The -User part (DPAPI blob, config.json) needs the counter user's own session and is proven on the dev PC and by
  the agent's Go tests (TestProtectToken, TestProtectTokenIgnoresAByteOrderMark).
#>
param([Parameter(Mandatory = $true)] [string] $AgentExe)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:CI -ne 'true') { throw 'test-install-agent.ps1 changes users, ACLs and scheduled tasks: CI only.' }

$installer = Join-Path $PSScriptRoot 'install-agent.ps1'
$userName = 'bvrcounterci'
$root = 'C:\bvr-ci'
$prog = Join-Path $root 'prog'
$cfg = Join-Path $root 'cfg'
$task = 'BVR CI Print Agent'
$failures = New-Object System.Collections.Generic.List[string]

function Check([bool] $ok, [string] $what) {
    if ($ok) { Write-Host "PASS  $what" } else { Write-Host "FAIL  $what"; $failures.Add($what) }
}

function Invoke-Installer([string[]] $arguments) {
    # Windows PowerShell 5.1 turns a child's stderr captured with 2>&1 into a terminating error under 'Stop', so an
    # expected refusal would end the test (CI run 49725528829). Capture it under 'Continue' and judge the exit code.
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installer @arguments 2>&1 | Out-String
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $saved
    }
    return @{ Code = $code; Out = $out }
}

function Get-RuleSids([string] $path) {
    $acl = Get-Acl -LiteralPath $path
    $sids = foreach ($r in $acl.Access) {
        try { $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { $r.IdentityReference.Value }
    }
    return @{ Protected = $acl.AreAccessRulesProtected; Sids = @($sids | Sort-Object -Unique); Rules = $acl.Access }
}

$machineArgs = @('-Machine', '-CounterUser', $userName, '-AgentExe', $AgentExe, '-InstallDir', $prog, '-ConfigDir', $cfg, '-TaskName', $task)
$userSid = $null
try {
    # An unknown user is refused before anything is created.
    $r = Invoke-Installer @('-Machine', '-CounterUser', 'no-such-user-bvr', '-AgentExe', $AgentExe, '-InstallDir', $prog, '-ConfigDir', $cfg, '-TaskName', $task)
    Check ($r.Code -ne 0 -and $r.Out -match 'was not found' -and -not (Test-Path $prog)) 'unknown Windows user is refused and nothing is created'

    $password = ConvertTo-SecureString ([Guid]::NewGuid().ToString() + 'aA1!') -AsPlainText -Force
    New-LocalUser -Name $userName -Password $password -Description 'BVR CI installer test' | Out-Null
    $userSid = (New-Object Security.Principal.NTAccount($userName)).Translate([Security.Principal.SecurityIdentifier]).Value

    $r = Invoke-Installer $machineArgs
    Write-Host $r.Out
    Check ($r.Code -eq 0) 'install-agent.ps1 -Machine exits 0'

    $want = @('S-1-5-18', 'S-1-5-32-544', $userSid) | Sort-Object
    foreach ($dir in @($prog, $cfg)) {
        $a = Get-RuleSids $dir
        Check $a.Protected "$dir does not inherit (RT-10)"
        Check ((Compare-Object $a.Sids $want) -eq $null) "$dir grants only SYSTEM, Administrators and the counter user (got $($a.Sids -join ', '))"
        $userRule = $a.Rules | Where-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -eq $userSid }
        Check (($userRule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Modify) -eq [Security.AccessControl.FileSystemRights]::Modify) "$dir lets the counter user modify (self-update, config saves)"
        Check (-not (($userRule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ChangePermissions) -eq [Security.AccessControl.FileSystemRights]::ChangePermissions)) "$dir does not let the counter user change permissions"
    }
    $exe = Join-Path $prog 'agent.exe'
    $v = (& $exe --version | Out-String).Trim()
    Check ($LASTEXITCODE -eq 0 -and $v -ne '') "agent.exe copied and runs --version ($v)"

    $t = Get-ScheduledTask -TaskName $task
    Check ($t.Principal.UserId -match "(^|\\)$userName$") "task runs as the counter user ($($t.Principal.UserId))"
    Check ("$($t.Principal.LogonType)" -eq 'Interactive') 'task runs in the desktop session (pill and sounds need it)'
    Check ("$($t.Principal.RunLevel)" -eq 'Limited') 'task runs without elevation'
    $trig = @($t.Triggers)
    Check ($trig.Count -eq 1 -and $trig[0].CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' -and $trig[0].UserId -match "(^|\\)$userName$") 'one trigger: at the counter user''s logon'
    Check ($t.Settings.RestartCount -eq 999 -and $t.Settings.RestartInterval -eq 'PT1M') 'restarted every minute on failure (RT-06)'
    Check ($t.Settings.ExecutionTimeLimit -eq 'PT0S') 'never stopped for running long'
    Check ("$($t.Settings.MultipleInstances)" -eq 'IgnoreNew') 'a second start of the task is ignored'
    Check ($t.Settings.DisallowStartIfOnBatteries -eq $false -and $t.Settings.StopIfGoingOnBatteries -eq $false) 'runs on battery (laptop counter PC)'
    Check (@($t.Actions)[0].Execute -eq $exe) "task starts $exe"

    if (Get-Command Get-MpPreference -ErrorAction SilentlyContinue) {
        $ex = $null
        try { $ex = (Get-MpPreference).ExclusionPath } catch { }
        if ($ex) { Check ($ex -contains $prog) 'Defender excludes the program folder' } else { Write-Host 'SKIP  Defender exclusion (Defender not active on this runner)' }
    }

    # Re-run: safe, and a config.json someone made readable to everyone is brought back under the folder rules.
    Set-Content -LiteralPath (Join-Path $cfg 'config.json') -Value '{}' -Encoding ASCII
    & icacls.exe (Join-Path $cfg 'config.json') /inheritance:d /grant '*S-1-1-0:(R)' /Q | Out-Null
    $r = Invoke-Installer $machineArgs
    Check ($r.Code -eq 0) 'running -Machine again succeeds'
    $f = Get-RuleSids (Join-Path $cfg 'config.json')
    Check (-not ($f.Sids -contains 'S-1-1-0')) 'a config.json readable by Everyone is reset to the folder rules on re-run'

    # A running agent.exe is not overwritten. The probe waits up to 30 s for this shell (--wait-parent-pid) before it
    # reads its (missing) config, so it is running while the installer looks.
    $p = Start-Process -FilePath $exe -ArgumentList @('--wait-parent-pid', "$PID", '--config', (Join-Path $root 'missing.json')) -PassThru -WindowStyle Hidden
    Start-Sleep -Milliseconds 200
    if (-not $p.HasExited) {
        $r = Invoke-Installer $machineArgs
        Check ($r.Code -ne 0 -and $r.Out -match 'is running') 'refuses to replace a running agent.exe'
        Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
    } else {
        Write-Host 'SKIP  running-agent refusal (the probe agent exited at once)'
    }
} finally {
    Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
    if (Get-Command Remove-MpPreference -ErrorAction SilentlyContinue) { try { Remove-MpPreference -ExclusionPath $prog } catch { } }
    Remove-LocalUser -Name $userName -ErrorAction SilentlyContinue
    if (Test-Path $root) { Remove-Item -Recurse -Force $root }
}

if ($failures.Count -gt 0) { throw "$($failures.Count) installer check(s) failed: $($failures -join '; ')" }
Write-Host 'install-agent.ps1 -Machine: ALL PASS'
# The last installer run above is an expected refusal (exit 1). GitHub's powershell step ends with $LASTEXITCODE, so
# say success explicitly (CI run 49727915364: every check passed, the step still failed).
exit 0
