'use strict';

/**
 * Pure helpers for the Windows in-app update helper.
 *
 * The running app cannot replace its own `app.asar` on Windows, so it starts a
 * short PowerShell helper that waits for the app to exit, swaps the archive and
 * opens the app again. An install under Program Files needs one UAC prompt to
 * write there; the helper runs elevated for that copy only and reopens the app
 * through Explorer so FinanceHub itself keeps normal user rights.
 */

const fs = require('node:fs');
const path = require('node:path');

function quotePowerShell(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** Same-directory write check with the same rights the helper will have. */
function canWriteDirectory(directory) {
  const probe = path.join(directory, `.financehub-write-test-${process.pid}-${Date.now()}`);
  try {
    fs.closeSync(fs.openSync(probe, 'wx'));
    fs.unlinkSync(probe);
    return true;
  } catch {
    try { fs.unlinkSync(probe); } catch { /* the probe was never created */ }
    return false;
  }
}

function buildInstallHelper({ appPid, staged, target, log, exe, sha256, elevated = false }) {
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error('The update helper needs the archive SHA-256');
  }
  const restart = elevated
    ? `  Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + $Exe + '"')`
    : '  Start-Process -FilePath $Exe';
  return [
    `$AppPid = ${Number(appPid)}`,
    `$NewAsar = ${quotePowerShell(staged)}`,
    `$TargetAsar = ${quotePowerShell(target)}`,
    `$Exe = ${quotePowerShell(exe)}`,
    `$Log = ${quotePowerShell(log)}`,
    `$ExpectedHash = '${sha256}'`,
    "$ErrorActionPreference = 'Stop'",
    'function Wait-ForExit {',
    '  for ($i = 0; $i -lt 120; $i++) {',
    '    if (-not (Get-Process -Id $AppPid -ErrorAction SilentlyContinue)) { return }',
    '    Start-Sleep -Milliseconds 500',
    '  }',
    '}',
    'function Start-FinanceHub {',
    restart,
    '}',
    'try {',
    '  Wait-ForExit',
    '  Start-Sleep -Milliseconds 700',
    '  $actualHash = (Get-FileHash -LiteralPath $NewAsar -Algorithm SHA256).Hash.ToLowerInvariant()',
    "  if ($actualHash -ne $ExpectedHash) { throw 'The staged update failed its checksum' }",
    '  $backup = "$TargetAsar.bak"',
    '  for ($i = 0; $i -lt 20; $i++) {',
    '    try { Copy-Item -LiteralPath $TargetAsar -Destination $backup -Force -ErrorAction Stop; break }',
    '    catch { Start-Sleep -Milliseconds 300 }',
    '  }',
    '  $copied = $false',
    '  for ($i = 0; $i -lt 40; $i++) {',
    '    try { Copy-Item -LiteralPath $NewAsar -Destination "$TargetAsar.new" -Force -ErrorAction Stop; Move-Item -LiteralPath "$TargetAsar.new" -Destination $TargetAsar -Force -ErrorAction Stop; $copied = $true; break }',
    '    catch { Start-Sleep -Milliseconds 250 }',
    '  }',
    "  if (-not $copied) { throw 'The updated archive was not written' }",
    '  Remove-Item -LiteralPath $NewAsar -Force -ErrorAction SilentlyContinue',
    '  Start-FinanceHub',
    '} catch {',
    '  "$(Get-Date -Format o) $($_.Exception.Message)" | Out-File -LiteralPath $Log -Append -Encoding utf8',
    '  Start-FinanceHub',
    '}',
    '',
  ].join('\r\n');
}

function buildHelperLauncher({ powershell, encoded, elevated = false }) {
  if (elevated) {
    return [
      "$ErrorActionPreference = 'Stop'",
      `$arguments = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}')`,
      `Start-Process -FilePath ${quotePowerShell(powershell)} -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden | Out-Null`,
    ].join('\r\n');
  }
  const launch = `"${powershell}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded}`;
  return [
    "$ErrorActionPreference = 'Stop'",
    `$commandLine = ${quotePowerShell(launch)}`,
    '$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $commandLine }',
    'if ($result.ReturnValue -ne 0) { throw "Process creation returned $($result.ReturnValue)" }',
  ].join('\r\n');
}

module.exports = {
  buildHelperLauncher,
  buildInstallHelper,
  canWriteDirectory,
};
