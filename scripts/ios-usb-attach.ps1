#requires -RunAsAdministrator
<#
    Attaches the connected iPhone to WSL for `npm run ios:install`.

    Run elevated (the installer does this for you through Start-Process -Verb
    RunAs). It:
      1. finds the Apple USB device's bus id, rescanning and restarting a
         descriptor-failed "Unknown USB Device" if Windows has not enumerated it,
      2. stops the Apple Mobile Device Service, which otherwise holds the USB
         interface and makes usbipd report "Device busy",
      3.     attaches with --auto-attach in a hidden background loop, so unplugging
         and replugging re-attach without another prompt (a reboot needs one
         more run).

    Everything is written to -LogFile as well as the console, because the
    elevated window closes before the caller can read it.
#>
param(
    [string]$LogFile = '',
    [string]$Distro = ''
)

$ErrorActionPreference = 'Continue'

if ($LogFile) {
    try { Start-Transcript -Path $LogFile -Force | Out-Null } catch { }
}

function Write-Step([string]$message) {
    Write-Output "== $message"
}

function Find-Apple([string]$listOutput) {
    ($listOutput -split "`r?`n") | Where-Object { $_ -match '05ac:12a8' } | Select-Object -First 1
}

Write-Step 'looking for the iPhone'
$device = Find-Apple (usbipd list | Out-String)

if (-not $device) {
    Write-Step 'not enumerated; rescanning USB'
    pnputil /scan-devices | Out-Null
    Start-Sleep -Seconds 5
    $device = Find-Apple (usbipd list | Out-String)
}

if (-not $device) {
    # A descriptor failure leaves an anonymous device that a restart can revive.
    $unknown = Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue |
        Where-Object { $_.FriendlyName -like 'Unknown USB Device*' -and $_.InstanceId -like 'USB\*' }
    foreach ($candidate in $unknown) {
        Write-Step "restarting $($candidate.InstanceId)"
        pnputil /restart-device "$($candidate.InstanceId)" | Out-Null
        Start-Sleep -Seconds 4
    }
    if ($unknown) {
        pnputil /scan-devices | Out-Null
        Start-Sleep -Seconds 4
        $device = Find-Apple (usbipd list | Out-String)
    }
}

if (-not $device) {
    Write-Output 'RESULT: MISSING'
    Write-Output 'The iPhone is not visible on USB. Check the cable and that the phone is unlocked.'
    if ($LogFile) { try { Stop-Transcript | Out-Null } catch { } }
    exit 2
}

$busid = ($device.Trim() -split '\s+')[0]
Write-Step "iPhone on bus $busid"

if ($device -match 'Attached') {
    # The Windows side still thinks it is attached, but WSL cannot see it —
    # usually after a reboot. Re-attach so the tunnel is rebuilt.
    Write-Step "detaching stale attachment on $busid"
    & usbipd detach --busid $busid 2>&1 | ForEach-Object { Write-Output $_ }
    Start-Sleep -Seconds 2
}

Write-Step 'stopping the Apple Mobile Device Service'
Stop-Service -Name 'Apple Mobile Device Service' -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2

$attachArgs = @('attach', '--auto-attach', '--busid', $busid)
if ($Distro) { $attachArgs += @('--wsl', $Distro) } else { $attachArgs += '--wsl' }

Write-Step "attaching $busid to WSL"
# --auto-attach keeps a foreground loop open, which would block the installer
# forever; run that loop hidden and wait for the attach to be confirmed instead.
Start-Process -FilePath 'usbipd' -ArgumentList $attachArgs -WindowStyle Hidden

$after = ''
# Keep this well inside the installer's 30-second cap.
for ($attempt = 0; $attempt -lt 12; $attempt += 1) {
    Start-Sleep -Seconds 1
    $after = Find-Apple (usbipd list | Out-String)
    if ($after -match 'Attached') { break }
}

if ($after -match 'Attached') {
    Write-Output "RESULT: ATTACHED $busid"
    if ($LogFile) { try { Stop-Transcript | Out-Null } catch { } }
    exit 0
}

Write-Output "RESULT: FAILED $busid"
usbipd list | ForEach-Object { Write-Output $_ }
if ($LogFile) { try { Stop-Transcript | Out-Null } catch { } }
exit 1
