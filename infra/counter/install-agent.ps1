<#
.SYNOPSIS
  Installs the Nagaraju print agent on the Counter PC (Slice 4.9, BD-119; RT-06, RT-10, C2:L640-L667).

.DESCRIPTION
  Two parts, run in this order:

  1) -Machine, in an ADMINISTRATOR PowerShell:
       program folder (only SYSTEM, Administrators and the counter user; the user may modify it so the self-updater
       can swap agent.exe), config folder with the same ACL (RT-10), agent.exe copied in, a Windows Defender
       exclusion for the program folder (the updater writes and runs agent.new.exe), and the scheduled task
       "Nagaraju Print Agent": at the counter user's logon, in their desktop session (the alert pill and sounds need
       it), and checked every minute: started again if it is not running, left alone if it is (BD-137). Never stopped
       for running long.

  2) -User, in a normal PowerShell signed in AS THE COUNTER USER (a DPAPI blob opens only for the user who made it):
       reads the device token from the clipboard (Admin -> Staff -> Mint Token -> Copy Token), turns it into a DPAPI
       blob with agent.exe --protect-token, clears the clipboard, writes config.json (ASCII, no BOM, via a temp file
       and a rename), and runs agent.exe --check-config. The token and the blob are never printed.

  Re-running either part is safe. Steps are in docs/ops/CONNECT_PRINTERS_STEP_BY_STEP.md.

.EXAMPLE
  .\install-agent.ps1 -Machine -CounterUser CounterUser -AgentExe .\nagaraju-print-agent.exe

.EXAMPLE
  .\install-agent.ps1 -User -CounterBillIp 192.168.1.50 -KitchenKotIp 192.168.1.51
#>
[CmdletBinding(DefaultParameterSetName = 'Machine')]
param(
    [Parameter(ParameterSetName = 'Machine', Mandatory = $true)] [switch] $Machine,
    [Parameter(ParameterSetName = 'Machine', Mandatory = $true)] [string] $CounterUser,
    [Parameter(ParameterSetName = 'Machine', Mandatory = $true)] [string] $AgentExe,
    [Parameter(ParameterSetName = 'Machine')] [switch] $SkipDefenderExclusion,
    [Parameter(ParameterSetName = 'Machine')] [string] $TaskName = 'Nagaraju Print Agent',

    [Parameter(ParameterSetName = 'User', Mandatory = $true)] [switch] $User,
    [Parameter(ParameterSetName = 'User', Mandatory = $true)] [string] $CounterBillIp,
    [Parameter(ParameterSetName = 'User', Mandatory = $true)] [string] $KitchenKotIp,
    [Parameter(ParameterSetName = 'User')] [int] $CounterBillPort = 9100,
    [Parameter(ParameterSetName = 'User')] [int] $KitchenKotPort = 9100,
    [Parameter(ParameterSetName = 'User')] [string] $WssUrl = 'wss://order.bangaruvakili.in/api/wss/print-agent',
    [Parameter(ParameterSetName = 'User')] [string] $ManifestUrl = '',
    [Parameter(ParameterSetName = 'User')] [switch] $TokenFromStdin, # for the CI test; operators use the clipboard
    [Parameter(ParameterSetName = 'User')] [switch] $Force,          # replace an existing config.json

    [string] $InstallDir = 'C:\NagarajuPrintAgent',
    [string] $ConfigDir = (Join-Path $env:ProgramData 'NagarajuPrintAgent')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Step([string] $text) { Write-Host "==> $text" }

function Invoke-Native([string] $exe, [string[]] $arguments) {
    & $exe @arguments
    if ($LASTEXITCODE -ne 0) { throw "$exe $($arguments -join ' ') exited $LASTEXITCODE" }
}

# Only SYSTEM (S-1-5-18), Administrators (S-1-5-32-544) and the counter user; nothing inherited (RT-10).
function Set-OwnerOnlyAcl([string] $dir, [string] $userSid) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    Invoke-Native 'icacls.exe' @($dir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', "*${userSid}:(OI)(CI)M", '/Q')
    # Files already in the folder take the folder's rules (a config.json made before this step).
    if (Get-ChildItem -LiteralPath $dir -Force | Select-Object -First 1) {
        Invoke-Native 'icacls.exe' @((Join-Path $dir '*'), '/reset', '/T', '/C', '/Q')
    }
}

function Install-Machine {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Run -Machine in an administrator PowerShell.'
    }
    try {
        $sid = (New-Object Security.Principal.NTAccount($CounterUser)).Translate([Security.Principal.SecurityIdentifier]).Value
    } catch {
        throw "Windows user '$CounterUser' was not found on this PC."
    }
    if (-not (Test-Path -LiteralPath $AgentExe -PathType Leaf)) { throw "Agent program not found: $AgentExe" }
    $version = (& $AgentExe --version | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $version) { throw "$AgentExe --version failed: is it the print agent?" }

    Step "Program folder $InstallDir (SYSTEM, Administrators, $CounterUser)"
    Set-OwnerOnlyAcl $InstallDir $sid
    $target = Join-Path $InstallDir 'agent.exe'
    $running = Get-Process -Name 'agent' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $target }
    if ($running) { throw "The agent is running from $target. Sign $CounterUser out of Windows and run again (a closed agent starts again within a minute)." }
    Copy-Item -LiteralPath $AgentExe -Destination $target -Force
    Invoke-Native 'icacls.exe' @($target, '/reset', '/Q')

    Step "Config folder $ConfigDir (RT-10)"
    Set-OwnerOnlyAcl $ConfigDir $sid

    if ($SkipDefenderExclusion) {
        Step 'Defender exclusion skipped (-SkipDefenderExclusion)'
    } elseif (Get-Command Add-MpPreference -ErrorAction SilentlyContinue) {
        Step "Windows Defender exclusion for $InstallDir (self-update writes and runs agent.new.exe)"
        try { Add-MpPreference -ExclusionPath $InstallDir } catch { Write-Warning "Defender exclusion not added: $($_.Exception.Message)" }
    } else {
        Write-Warning 'Windows Defender cmdlets are not available; no exclusion added.'
    }

    Step "Scheduled task '$TaskName': starts at $CounterUser's logon, checked every minute (RT-06)"
    $action = New-ScheduledTaskAction -Execute $target -WorkingDirectory $InstallDir
    # Task Scheduler can count a program that crashed or was killed as "completed", so RestartCount alone may not
    # bring it back (BD-137). The minute trigger does: IgnoreNew drops it while the agent runs, it only starts anything while
    # the counter user is signed in, and the agent's mutex (BD-119) covers a copy started outside the task.
    $triggers = @(
        (New-ScheduledTaskTrigger -AtLogOn -User $CounterUser),
        (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1))
    )
    $taskPrincipal = New-ScheduledTaskPrincipal -UserId $CounterUser -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
        -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $triggers -Principal $taskPrincipal `
        -Settings $settings -Description 'Nagaraju print agent (BD-119). Installed by infra/counter/install-agent.ps1.' -Force | Out-Null

    Write-Host ''
    Write-Host "Installed print agent $version for $CounterUser."
    Write-Host "Next: sign in to Windows as $CounterUser and run this script with -User (see the guide)."
}

function Test-PrivateIPv4([string] $ip) {
    $addr = $null
    if (-not [Net.IPAddress]::TryParse($ip, [ref] $addr) -or $addr.AddressFamily -ne 'InterNetwork') { return $false }
    $b = $addr.GetAddressBytes()
    return ($b[0] -eq 10) -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31) -or ($b[0] -eq 192 -and $b[1] -eq 168) -or ($b[0] -eq 127)
}

function Install-User {
    $exe = Join-Path $InstallDir 'agent.exe'
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw "$exe not found: run -Machine first (as administrator)." }
    foreach ($ip in @($CounterBillIp, $KitchenKotIp)) {
        if (-not (Test-PrivateIPv4 $ip)) { throw "Printer IP $ip must be a private LAN IPv4 (10.x, 172.16-31.x, 192.168.x) (RT-05)." }
    }
    if ($CounterBillIp -eq $KitchenKotIp -and $CounterBillPort -eq $KitchenKotPort) { throw 'Counter and kitchen printers have the same address.' }
    $config = Join-Path $ConfigDir 'config.json'
    if ((Test-Path -LiteralPath $config) -and -not $Force) { throw "$config exists. Add -Force to replace it." }

    if ($TokenFromStdin) {
        $token = [Console]::In.ReadToEnd()
    } else {
        $token = (Get-Clipboard -Raw)
    }
    # A piped stdin can start with a byte-order mark, which String.Trim() keeps; the token itself is ASCII.
    $token = "$token".Trim().Trim([char]0xFEFF).Trim()
    if (-not $token) { throw 'No token: in Admin click Copy Token first.' }

    Step 'Encrypting the token for this Windows user (DPAPI, --protect-token)'
    $OutputEncoding = New-Object Text.ASCIIEncoding # what PowerShell 5.1 uses to pipe text into agent.exe
    $blob = ($token | & $exe --protect-token | Out-String).Trim()
    $code = $LASTEXITCODE
    $token = $null
    if (-not $TokenFromStdin) { Set-Clipboard -Value ' ' }
    if ($code -ne 0 -or -not $blob) { throw 'agent.exe --protect-token refused the token (copy it again from Admin).' }

    Step "Writing $config"
    $body = [ordered]@{
        wss_url                    = $WssUrl
        counter_bill_ip            = $CounterBillIp
        counter_bill_port          = $CounterBillPort
        kitchen_kot_ip             = $KitchenKotIp
        kitchen_kot_port           = $KitchenKotPort
        device_api_token_dpapi_b64 = $blob
        dev_plaintext_token        = ''
        update_manifest_url        = $ManifestUrl
        agent_ed25519_public_key   = ''
    } | ConvertTo-Json
    $temp = Join-Path $ConfigDir ('config.json.' + [Guid]::NewGuid().ToString('N') + '.tmp')
    [IO.File]::WriteAllText($temp, $body, (New-Object Text.ASCIIEncoding))
    Move-Item -LiteralPath $temp -Destination $config -Force
    $blob = $null

    Step 'Checking the config (agent.exe --check-config)'
    Invoke-Native $exe @('--config', $config, '--check-config')
    Write-Host ''
    Write-Host 'Done. The agent starts within a minute. Then open http://127.0.0.1:9191 to test print.'
}

if ($PSCmdlet.ParameterSetName -eq 'Machine') { Install-Machine } else { Install-User }
