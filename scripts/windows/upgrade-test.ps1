# Windows 安装 / 运行 / 应用内升级测试（GitHub Actions windows 运行器）。
#   1. 若提供上一正式版安装程序：先装上一版，再用本版本更新包走“应用内升级”流程
#   2. 否则直接静默安装本版本
#   3. 冒烟测试（加载界面、版本号、桌面桥接）
#   4. 本版本更新包对已安装的同版本必须被拒绝
#   5. 用“下一版本”测试更新包走应用内升级，确认本版本今后可以在应用内升级
param(
  [Parameter(Mandatory = $true)][string]$Setup,
  [Parameter(Mandatory = $true)][string]$Update,
  [Parameter(Mandatory = $true)][string]$NextUpdate,
  [Parameter(Mandatory = $true)][string]$OutDir,
  [string]$PreviousSetup = ''
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path $OutDir).Path
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\dafeiyu'
$exe = Join-Path $installDir 'Dafeiyu.exe'

function Read-Manifest([string]$zip) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [System.IO.Compression.ZipFile]::OpenRead((Resolve-Path $zip).Path)
  try {
    $entry = $archive.GetEntry('manifest.json')
    $reader = New-Object System.IO.StreamReader($entry.Open())
    try { return ($reader.ReadToEnd() | ConvertFrom-Json) } finally { $reader.Dispose() }
  } finally { $archive.Dispose() }
}

# 只等待进程本身退出：PowerShell 7 的 Start-Process -Wait 会等待整个进程树，
# 而 --apply-update 会派生安装程序并在安装后重新打开应用
function Wait-Process-Only([string]$file, [string[]]$arguments, [int]$timeoutSeconds = 180) {
  $process = Start-Process -FilePath $file -ArgumentList $arguments -PassThru
  $null = $process.Handle
  if (-not $process.WaitForExit($timeoutSeconds * 1000)) {
    $process | Stop-Process -Force
    throw "$(Split-Path $file -Leaf) $($arguments -join ' ') 超时"
  }
  return $process.ExitCode
}

function Invoke-App([string[]]$arguments) {
  return Wait-Process-Only $exe $arguments
}

function Get-InstalledVersion {
  $file = Join-Path $OutDir 'print-version.json'
  Remove-Item $file -ErrorAction SilentlyContinue
  $code = Invoke-App @("--print-version=`"$file`"")
  if ($code -ne 0 -or -not (Test-Path $file)) { throw "--print-version 失败（退出码 $code）" }
  return (Get-Content $file -Raw | ConvertFrom-Json).version
}

function Assert-Version([string]$expected) {
  $actual = Get-InstalledVersion
  if ($actual -ne $expected) { throw "已安装版本为 $actual，期望 $expected" }
  Write-Host "✓ 已安装版本 $actual"
}

function Install-Silently([string]$installer) {
  Write-Host "→ 静默安装 $(Split-Path $installer -Leaf)"
  $code = Wait-Process-Only $installer @('/S') 600
  if ($code -ne 0) { throw "安装程序退出码 $code" }
  if (-not (Test-Path $exe)) { throw "安装后找不到 $exe" }
}

function Invoke-Smoke([string]$label, [string]$expected) {
  $file = Join-Path $OutDir "smoke-$label.json"
  Remove-Item $file, "$file.png" -ErrorAction SilentlyContinue
  $code = Invoke-App @("--smoke-test=`"$file`"")
  if (-not (Test-Path $file)) { throw "冒烟测试没有输出（退出码 $code）" }
  $result = Get-Content $file -Raw | ConvertFrom-Json
  Write-Host ($result | ConvertTo-Json -Compress)
  if ($code -ne 0 -or -not $result.ok -or $result.version -ne $expected) { throw "冒烟测试失败：$label" }
  Write-Host "✓ 冒烟测试通过：$label（界面加载、版本 $expected、桌面桥接可用）"
}

function Invoke-Inspect([string]$zip) {
  $file = Join-Path $OutDir 'inspect.json'
  Remove-Item $file -ErrorAction SilentlyContinue
  $code = Invoke-App @("--inspect-update=`"$zip`"", "--result=`"$file`"")
  return @{ Code = $code; Result = (Get-Content $file -Raw | ConvertFrom-Json) }
}

function Invoke-InAppUpdate([string]$zip) {
  $manifest = Read-Manifest $zip
  $target = $manifest.version
  Write-Host "→ 应用内升级到 $target（更新包 $(Split-Path $zip -Leaf)）"
  $inspection = Invoke-Inspect $zip
  if ($inspection.Code -ne 0 -or -not $inspection.Result.ok) { throw "更新包校验失败：$($inspection.Result | ConvertTo-Json -Compress)" }
  $file = Join-Path $OutDir "apply-$target.json"
  $code = Invoke-App @("--apply-update=`"$zip`"", "--result=`"$file`"")
  if ($code -ne 0) { throw "--apply-update 退出码 $code：$(Get-Content $file -Raw -ErrorAction SilentlyContinue)" }
  # 应用退出后由安装程序静默覆盖安装，完成后自动重新打开应用
  $deadline = (Get-Date).AddMinutes(5)
  $setupName = [System.IO.Path]::GetFileNameWithoutExtension($manifest.file)
  do {
    Start-Sleep -Seconds 3
    $installerRunning = @(Get-Process -Name $setupName -ErrorAction SilentlyContinue).Count -gt 0
    $productVersion = if (Test-Path $exe) { (Get-Item $exe).VersionInfo.ProductVersion } else { '' }
    if (-not $installerRunning -and ($productVersion -eq $target -or $productVersion -eq "$target.0")) { break }
    if ((Get-Date) -gt $deadline) { throw "等待升级到 $target 超时（当前 $productVersion，安装程序运行中：$installerRunning）" }
  } while ($true)
  # --force-run 会在安装后重新打开应用，确认它启动后关闭
  $relaunched = $false
  for ($i = 0; $i -lt 20; $i++) {
    if (Get-Process -Name 'Dafeiyu' -ErrorAction SilentlyContinue) { $relaunched = $true; break }
    Start-Sleep -Seconds 1
  }
  if (-not $relaunched) { Write-Host '::warning::升级后应用没有自动重新打开' } else { Write-Host '✓ 升级后应用已自动重新打开' }
  Get-Process -Name 'Dafeiyu' -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Seconds 2
  Assert-Version $target
  Write-Host "✓ 应用内升级到 $target 成功"
}

$current = (Read-Manifest $Update).version
$next = (Read-Manifest $NextUpdate).version
Write-Host "本版本 $current，下一版本测试包 $next"

if ($PreviousSetup -and (Test-Path $PreviousSetup)) {
  Install-Silently $PreviousSetup
  $previousVersion = Get-InstalledVersion
  Write-Host "✓ 已安装上一正式版 $previousVersion"
  Invoke-InAppUpdate $Update
} else {
  Install-Silently $Setup
  Assert-Version $current
}
Invoke-Smoke 'current' $current

$same = Invoke-Inspect $Update
if ($same.Code -eq 0 -or $same.Result.reason -ne 'same') { throw "同版本更新包应被拒绝：$($same.Result | ConvertTo-Json -Compress)" }
Write-Host '✓ 同版本更新包被拒绝'

Invoke-InAppUpdate $NextUpdate
Invoke-Smoke 'next' $next

$older = Invoke-Inspect $Update
if ($older.Code -eq 0 -or $older.Result.reason -ne 'older') { throw "旧版本更新包应被拒绝：$($older.Result | ConvertTo-Json -Compress)" }
Write-Host '✓ 旧版本更新包被拒绝（不允许降级）'
Write-Host '✓ Windows 安装与应用内升级测试通过'
