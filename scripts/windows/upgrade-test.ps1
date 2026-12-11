# Windows 安装 / 运行 / 升级测试（GitHub Actions windows 运行器）。
#   1. 若提供上一正式版安装程序：先装上一版（默认位置），再用本版本更新包走“上传更新包”升级
#      （上一版与本版本同号时直接用本版本安装程序覆盖安装），确认仍在默认位置
#   2. 用 /S /D= 把本版本安装到自定义文件夹（带空格和中文），旧位置的程序应被卸载
#   3. 冒烟测试（加载界面、版本号、桌面桥接）
#   4. 本版本更新包对已安装的同版本必须被拒绝；去掉发布签名的更新包必须被拒绝
#   5. “检查更新”：本地模拟 GitHub Releases 提供下一版本，应用在线下载、校验并升级，必须仍装在自定义文件夹
#   6. 旧版本更新包被拒绝（不允许降级）
#   7. 更改数据存放位置：搬到自定义文件夹（带空格和中文），聊天数据（Chromium 存储）与 DSH 数据跟着搬，
#      旧位置只剩指针文件；在线升级后仍用自定义位置；最后搬回默认位置
#   8. “只更新界面”的小更新包：电脑端程序没变时，检查更新只下载界面（约 8MB），装到数据文件夹，
#      版本号和界面换成新版，安装的程序不变；比它旧的完整更新包被拒绝
#   9. 静默卸载：程序删除、卸载信息清除，用户数据保留
param(
  [Parameter(Mandatory = $true)][string]$Setup,
  [Parameter(Mandatory = $true)][string]$Update,
  [Parameter(Mandatory = $true)][string]$NextUpdate,
  [Parameter(Mandatory = $true)][string]$WebUpdate,
  [Parameter(Mandatory = $true)][string]$OutDir,
  [string]$PreviousSetup = '',
  [string]$CustomDir = ''
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path $OutDir).Path
$defaultDir = Join-Path $env:LOCALAPPDATA 'Programs\dafeiyu'
if (-not $CustomDir) { $CustomDir = Join-Path $OutDir 'Custom Apps\大肥鱼' }
$script:exe = Join-Path $defaultDir 'Dafeiyu.exe'
$mockServer = Join-Path $PSScriptRoot '..\..\desktop\scripts\mock-release-server.mjs'

function Read-Manifest([string]$zip) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [System.IO.Compression.ZipFile]::OpenRead((Resolve-Path $zip).Path)
  try {
    $entry = $archive.GetEntry('manifest.json')
    $reader = New-Object System.IO.StreamReader($entry.Open())
    try { return ($reader.ReadToEnd() | ConvertFrom-Json) } finally { $reader.Dispose() }
  } finally { $archive.Dispose() }
}

function Get-VersionCode([string]$version) {
  $parts = $version.Split('.') | ForEach-Object { [int]$_ }
  return $parts[0] * 1000000 + $parts[1] * 1000 + $parts[2]
}

# 只等待进程本身退出：PowerShell 7 的 Start-Process -Wait 会等待整个进程树，
# 而 --apply-update / --online-update 会派生安装程序并在安装后重新打开应用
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
  return Wait-Process-Only $script:exe $arguments
}

function Use-InstallDir([string]$dir) {
  $script:exe = Join-Path $dir 'Dafeiyu.exe'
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

# 卸载信息（控制面板“程序和功能”）只能有一条，并指向 $dir
function Assert-InstallLocation([string]$dir) {
  $entries = @(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
      Where-Object { $_.DisplayName -like '大肥鱼*' })
  if ($entries.Count -ne 1) { throw "卸载信息应有 1 条，实际 $($entries.Count) 条" }
  $expected = Join-Path $dir 'Uninstall Dafeiyu.exe'
  if ($entries[0].UninstallString.IndexOf($expected, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
    throw "卸载信息指向 $($entries[0].UninstallString)，期望 $expected"
  }
  if (-not (Test-Path (Join-Path $dir 'Dafeiyu.exe'))) { throw "$dir 中没有 Dafeiyu.exe" }
  Write-Host "✓ 安装位置 $dir（$($entries[0].DisplayName)）"
}

function Install-Silently([string]$installer, [string]$dir = '') {
  $arguments = @('/S')
  # /D= 必须是最后一个参数，路径不加引号（即使包含空格）
  if ($dir) { $arguments += "/D=$dir" }
  Write-Host "→ 静默安装 $(Split-Path $installer -Leaf) $($arguments -join ' ')"
  $code = Wait-Process-Only $installer $arguments 600
  if ($code -ne 0) { throw "安装程序退出码 $code" }
  if (-not (Test-Path $script:exe)) { throw "安装后找不到 $script:exe" }
}

function Invoke-Smoke([string]$label, [string]$expected) {
  $file = Join-Path $OutDir "smoke-$label.json"
  Remove-Item $file, "$file.png" -ErrorAction SilentlyContinue
  $code = Invoke-App @("--smoke-test=`"$file`"")
  if (-not (Test-Path $file)) { throw "冒烟测试没有输出（退出码 $code）" }
  $result = Get-Content $file -Raw | ConvertFrom-Json
  Write-Host ($result | ConvertTo-Json -Compress)
  if ($code -ne 0 -or -not $result.ok -or $result.version -ne $expected) { throw "冒烟测试失败：$label" }
  $script:lastSmoke = $result
  Write-Host "✓ 冒烟测试通过：$label（界面加载、版本 $expected、桌面桥接可用，数据位置 $($result.userData)）"
}

# 与设置里“数据存放位置 → 更改 → 搬过去并重启”相同的检查与搬移（命令行版，不显示窗口）
function Move-DataDir([string]$picked, [string]$expected, [switch]$Exact) {
  $file = Join-Path $OutDir 'set-data-dir.json'
  Remove-Item $file -ErrorAction SilentlyContinue
  $arguments = @("--set-data-dir=`"$picked`"", "--result=`"$file`"", '--locale=zh-CN')
  if ($Exact) { $arguments += '--exact=1' }
  $code = Invoke-App $arguments
  $plan = Get-Content $file -Raw | ConvertFrom-Json
  Write-Host ($plan | ConvertTo-Json -Compress)
  if ($code -ne 0 -or -not $plan.ok) { throw "数据位置 $picked 被拒绝" }
  if ($plan.target -ne $expected) { throw "数据位置应为 $expected，实际 $($plan.target)" }
  $file = Join-Path $OutDir 'migrate-data-dir.json'
  Remove-Item $file -ErrorAction SilentlyContinue
  $code = Invoke-App @('--migrate-data-dir', "--result=`"$file`"")
  $result = Get-Content $file -Raw | ConvertFrom-Json
  Write-Host ($result | ConvertTo-Json -Compress)
  if ($code -ne 0 -or -not $result.ok) { throw "搬移数据到 $expected 失败：$($result.error)" }
}

# 旧的默认位置只能剩下记录数据位置的指针文件
function Assert-OnlyPointer([string]$dir) {
  $left = @(Get-ChildItem -LiteralPath $dir -Force | ForEach-Object { $_.Name })
  if ($left.Count -ne 1 -or $left[0] -ne 'data-location.json') { throw "$dir 里还有：$($left -join ', ')" }
}

function Assert-Smoke-Data([string]$dataDir, [string]$marker) {
  if ($script:lastSmoke.userData -ne $dataDir) { throw "数据位置应为 $dataDir，实际 $($script:lastSmoke.userData)" }
  if ($script:lastSmoke.storageMarker.previous -ne $marker) {
    throw "聊天数据（Chromium 存储）没有跟着搬过去：期望 $marker，实际 $($script:lastSmoke.storageMarker.previous)"
  }
}

function Invoke-Inspect([string]$zip) {
  $file = Join-Path $OutDir 'inspect.json'
  Remove-Item $file -ErrorAction SilentlyContinue
  $code = Invoke-App @("--inspect-update=`"$zip`"", "--result=`"$file`"")
  return @{ Code = $code; Result = (Get-Content $file -Raw | ConvertFrom-Json) }
}

# 应用退出后由安装程序静默覆盖安装，完成后自动重新打开应用（--force-run）
function Wait-Upgraded([string]$target, [string]$setupName) {
  $deadline = (Get-Date).AddMinutes(5)
  do {
    Start-Sleep -Seconds 3
    $installerRunning = @(Get-Process -Name $setupName -ErrorAction SilentlyContinue).Count -gt 0
    $productVersion = if (Test-Path $script:exe) { (Get-Item $script:exe).VersionInfo.ProductVersion } else { '' }
    if (-not $installerRunning -and ($productVersion -eq $target -or $productVersion -eq "$target.0")) { break }
    if ((Get-Date) -gt $deadline) { throw "等待升级到 $target 超时（当前 $productVersion，安装程序运行中：$installerRunning）" }
  } while ($true)
  $relaunched = $false
  for ($i = 0; $i -lt 20; $i++) {
    if (Get-Process -Name 'Dafeiyu' -ErrorAction SilentlyContinue) { $relaunched = $true; break }
    Start-Sleep -Seconds 1
  }
  if (-not $relaunched) { Write-Host '::warning::升级后应用没有自动重新打开' } else { Write-Host '✓ 升级后应用已自动重新打开' }
  Get-Process -Name 'Dafeiyu' -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Seconds 2
  Assert-Version $target
}

# 方式一：上传更新包
function Invoke-InAppUpdate([string]$zip) {
  $manifest = Read-Manifest $zip
  $target = $manifest.version
  Write-Host "→ 上传更新包升级到 $target（$(Split-Path $zip -Leaf)）"
  $inspection = Invoke-Inspect $zip
  if ($inspection.Code -ne 0 -or -not $inspection.Result.ok) { throw "更新包校验失败：$($inspection.Result | ConvertTo-Json -Compress)" }
  $file = Join-Path $OutDir "apply-$target.json"
  $code = Invoke-App @("--apply-update=`"$zip`"", "--result=`"$file`"")
  if ($code -ne 0) { throw "--apply-update 退出码 $code：$(Get-Content $file -Raw -ErrorAction SilentlyContinue)" }
  Wait-Upgraded $target ([System.IO.Path]::GetFileNameWithoutExtension($manifest.file))
  Write-Host "✓ 上传更新包升级到 $target 成功"
}

# 方式二：检查更新（本地模拟 GitHub Releases，提供 $zip 作为最新正式版）
function Start-MockRelease([string[]]$files) {
  $releaseDir = Join-Path $OutDir 'mock-release'
  Remove-Item $releaseDir -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null
  foreach ($file in $files) { Copy-Item $file $releaseDir }
  $portFile = Join-Path $OutDir 'mock-release.port'
  Remove-Item $portFile -ErrorAction SilentlyContinue
  $server = Start-Process -FilePath 'node' -PassThru -NoNewWindow -ArgumentList @(
    "`"$mockServer`"", '--dir', "`"$releaseDir`"", '--port-file', "`"$portFile`""
  )
  for ($i = 0; $i -lt 60 -and -not (Test-Path $portFile); $i++) { Start-Sleep -Milliseconds 500 }
  if (-not (Test-Path $portFile)) { $server | Stop-Process -Force -ErrorAction SilentlyContinue; throw '模拟发布服务器没有启动' }
  $origin = (Get-Content $portFile -Raw).Trim()
  $env:DFY_UPDATE_API = $origin
  $env:DFY_UPDATE_WEB = $origin
  Write-Host "→ 模拟 GitHub Releases：$origin（$(($files | ForEach-Object { Split-Path $_ -Leaf }) -join ', ')）"
  return $server
}

function Stop-MockRelease($server) {
  Remove-Item Env:DFY_UPDATE_API, Env:DFY_UPDATE_WEB -ErrorAction SilentlyContinue
  $server | Stop-Process -Force -ErrorAction SilentlyContinue
}

# 方式三：只更新界面的小更新包（检查更新时电脑端程序指纹相同，只下载界面文件，不运行安装程序）
function Invoke-WebLayerUpdate([string]$zip) {
  $manifest = Read-Manifest $zip
  $target = $manifest.version
  if ($manifest.kind -ne 'web-layer') { throw "$(Split-Path $zip -Leaf) 不是界面更新包" }
  $json = [System.IO.Path]::ChangeExtension($zip, '.json')
  $installedExe = (Get-Item $script:exe).VersionInfo.ProductVersion
  # 发布里同时有完整更新包时也应选小更新包；这里只放小更新包，选错了就找不到文件
  $server = Start-MockRelease @($zip, $json)
  try {
    $file = Join-Path $OutDir 'check-web-layer.json'
    $code = Invoke-App @('--check-update', "--result=`"$file`"")
    $check = Get-Content $file -Raw | ConvertFrom-Json
    Write-Host ($check | ConvertTo-Json -Compress -Depth 5)
    if ($code -ne 0 -or $check.status -ne 'available' -or $check.release.version -ne $target -or $check.release.kind -ne 'web-layer') {
      throw "检查更新应发现只更新界面的 $target"
    }
    Write-Host "✓ 检查更新发现 $target，只需下载界面（$([math]::Round($check.release.size / 1MB, 1)) MB）"
    $file = Join-Path $OutDir "online-web-layer-$target.json"
    $code = Invoke-App @('--online-update', "--result=`"$file`"")
    if ($code -ne 0) { throw "--online-update 退出码 $code：$(Get-Content $file -Raw -ErrorAction SilentlyContinue)" }
  } finally {
    Stop-MockRelease $server
  }
  Get-Process -Name 'Dafeiyu' -ErrorAction SilentlyContinue | Stop-Process -Force
  if ((Get-Item $script:exe).VersionInfo.ProductVersion -ne $installedExe) { throw '只更新界面时不应改动安装的程序' }
  $file = Join-Path $OutDir 'print-version-web-layer.json'
  Remove-Item $file -ErrorAction SilentlyContinue
  $code = Invoke-App @("--print-version=`"$file`"")
  $info = Get-Content $file -Raw | ConvertFrom-Json
  Write-Host ($info | ConvertTo-Json -Compress)
  if ($code -ne 0 -or $info.version -ne $target -or $info.webLayer -ne $target) { throw "装上小更新包后版本应为 $target" }
  if (-not (Test-Path -LiteralPath (Join-Path $info.dataDir "web-update\$target\index.html"))) { throw '数据文件夹里没有新界面' }
  Write-Host "✓ 小更新包已装到数据文件夹，大肥鱼版本 $target（安装的程序仍是 $($info.bundledVersion)）"
}

function Invoke-OnlineUpdate([string]$zip) {
  $manifest = Read-Manifest $zip
  $target = $manifest.version
  $releaseDir = Join-Path $OutDir 'mock-release'
  Remove-Item $releaseDir -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null
  Copy-Item $zip $releaseDir
  $portFile = Join-Path $OutDir 'mock-release.port'
  Remove-Item $portFile -ErrorAction SilentlyContinue
  $server = Start-Process -FilePath 'node' -PassThru -NoNewWindow -ArgumentList @(
    "`"$mockServer`"", '--dir', "`"$releaseDir`"", '--port-file', "`"$portFile`""
  )
  try {
    for ($i = 0; $i -lt 60 -and -not (Test-Path $portFile); $i++) { Start-Sleep -Milliseconds 500 }
    if (-not (Test-Path $portFile)) { throw '模拟发布服务器没有启动' }
    $origin = (Get-Content $portFile -Raw).Trim()
    $env:DFY_UPDATE_API = $origin
    $env:DFY_UPDATE_WEB = $origin
    Write-Host "→ 检查更新（模拟 GitHub Releases：$origin）"
    $file = Join-Path $OutDir 'check-update.json'
    $code = Invoke-App @('--check-update', "--result=`"$file`"")
    $check = Get-Content $file -Raw | ConvertFrom-Json
    Write-Host ($check | ConvertTo-Json -Compress -Depth 5)
    if ($code -ne 0 -or $check.status -ne 'available' -or $check.release.version -ne $target) {
      throw "检查更新应发现 $target"
    }
    Write-Host "✓ 检查更新发现新版本 $target"
    $file = Join-Path $OutDir "online-update-$target.json"
    $code = Invoke-App @('--online-update', "--result=`"$file`"")
    if ($code -ne 0) { throw "--online-update 退出码 $code：$(Get-Content $file -Raw -ErrorAction SilentlyContinue)" }
    Write-Host '✓ 已下载并通过 SHA256SUMS.txt 与更新包校验，安装程序已启动'
    Wait-Upgraded $target ([System.IO.Path]::GetFileNameWithoutExtension($manifest.file))
    Write-Host "✓ 检查更新在线升级到 $target 成功"
  } finally {
    Remove-Item Env:DFY_UPDATE_API, Env:DFY_UPDATE_WEB -ErrorAction SilentlyContinue
    $server | Stop-Process -Force -ErrorAction SilentlyContinue
  }
}

$current = (Read-Manifest $Update).version
$next = (Read-Manifest $NextUpdate).version
$webNext = (Read-Manifest $WebUpdate).version
Write-Host "本版本 $current，下一版本测试包 $next，界面小更新包 $webNext，自定义安装位置 $CustomDir"

if ($PreviousSetup -and (Test-Path $PreviousSetup)) {
  Use-InstallDir $defaultDir
  Install-Silently $PreviousSetup
  $previousVersion = Get-InstalledVersion
  Write-Host "✓ 已安装上一正式版 $previousVersion（默认位置）"
  if ((Get-VersionCode $previousVersion) -lt (Get-VersionCode $current)) {
    Invoke-InAppUpdate $Update
  } else {
    Write-Host "上一正式版与本版本同为 $previousVersion，直接用本版本安装程序覆盖安装"
    Install-Silently $Setup
    Assert-Version $current
  }
  Assert-InstallLocation $defaultDir
  Invoke-Smoke 'upgraded' $current
}

# 安装到自定义位置；已安装在默认位置时相当于“换个位置重新安装”
Use-InstallDir $CustomDir
Install-Silently $Setup $CustomDir
Assert-Version $current
Assert-InstallLocation $CustomDir
if (Test-Path (Join-Path $defaultDir 'Dafeiyu.exe')) { throw '换位置安装后，默认位置的旧程序没有被卸载' }
Invoke-Smoke 'current' $current

# 更改数据存放位置：选一个已有别的文件的文件夹，应自动在里面建 Dafeiyu 子文件夹
$defaultData = Join-Path $env:APPDATA 'Dafeiyu'
if ($script:lastSmoke.userData -ne $defaultData) { throw "默认数据位置应为 $defaultData，实际 $($script:lastSmoke.userData)" }
$marker = $script:lastSmoke.storageMarker.next
New-Item -ItemType Directory -Force -Path (Join-Path $defaultData 'dsh-home'), (Join-Path $defaultData 'dsh-engine\pkg') | Out-Null
Set-Content -LiteralPath (Join-Path $defaultData 'dsh-home\sentinel.txt') -Value 'dsh data'
Set-Content -LiteralPath (Join-Path $defaultData 'dsh-engine\pkg\package.json') -Value '{}'
$dataParent = Join-Path $OutDir 'Data Drive\我的数据'
New-Item -ItemType Directory -Force -Path $dataParent | Out-Null
Set-Content -LiteralPath (Join-Path $dataParent 'other.txt') -Value 'not ours'
$customData = Join-Path $dataParent 'Dafeiyu'
Move-DataDir $dataParent $customData
Assert-OnlyPointer $defaultData
if (-not (Test-Path -LiteralPath (Join-Path $customData 'dsh-home\sentinel.txt'))) { throw 'DSH 数据没有跟着搬过去' }
if (-not (Test-Path -LiteralPath (Join-Path $customData 'dsh-engine\pkg\package.json'))) { throw 'DSH 引擎没有跟着搬过去' }
Invoke-Smoke 'data-moved' $current
Assert-Smoke-Data $customData $marker
$marker = $script:lastSmoke.storageMarker.next
Assert-OnlyPointer $defaultData
Write-Host '✓ 数据搬到自定义文件夹：聊天数据、DSH 引擎与 DSH 数据都在新位置，默认位置只剩指针文件'

$same = Invoke-Inspect $Update
if ($same.Code -eq 0 -or $same.Result.reason -ne 'same') { throw "同版本更新包应被拒绝：$($same.Result | ConvertTo-Json -Compress)" }
Write-Host '✓ 同版本更新包被拒绝'

# 去掉签名的更新包（模拟被人改过或不是我们发布的包）必须被拒绝
$unsigned = Join-Path $OutDir 'unsigned-update.zip'
Copy-Item $NextUpdate $unsigned -Force
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [System.IO.Compression.ZipFile]::Open($unsigned, 'Update')
try { $archive.GetEntry('manifest.sig').Delete() } finally { $archive.Dispose() }
$bad = Invoke-Inspect $unsigned
if ($bad.Code -eq 0 -or $bad.Result.reason -ne 'bad-signature') { throw "没有签名的更新包应被拒绝：$($bad.Result | ConvertTo-Json -Compress)" }
Write-Host '✓ 没有发布签名的更新包被拒绝'

Invoke-OnlineUpdate $NextUpdate
Assert-InstallLocation $CustomDir
if (Test-Path (Join-Path $defaultDir 'Dafeiyu.exe')) { throw '在线升级装到了默认位置，没有沿用自定义位置' }
Write-Host '✓ 在线升级沿用了自定义安装位置'
Invoke-Smoke 'next' $next
Assert-Smoke-Data $customData $marker
$marker = $script:lastSmoke.storageMarker.next
Write-Host '✓ 在线升级后仍使用自定义数据位置'

# 搬回默认位置（设置里的“恢复默认位置”）
Move-DataDir $defaultData $defaultData -Exact
if (Test-Path -LiteralPath $customData) { throw "搬回默认位置后 $customData 应被删除" }
if (-not (Test-Path -LiteralPath (Join-Path $dataParent 'other.txt'))) { throw '不属于大肥鱼的文件被删除了' }
Invoke-Smoke 'data-restored' $next
Assert-Smoke-Data $defaultData $marker
if (-not (Test-Path -LiteralPath (Join-Path $defaultData 'dsh-home\sentinel.txt'))) { throw 'DSH 数据没有搬回默认位置' }
Write-Host '✓ 数据搬回默认位置'

# 只更新界面：电脑端程序没变（下一版本测试包与界面小更新包用同一份电脑端代码构建）
Invoke-WebLayerUpdate $WebUpdate
Invoke-Smoke 'web-layer' $webNext
if ($script:lastSmoke.webLayer -ne $webNext) { throw "冒烟测试应使用小更新包里的界面 $webNext" }
$olderFull = Invoke-Inspect $NextUpdate
if ($olderFull.Code -eq 0 -or $olderFull.Result.reason -ne 'older') { throw "比界面版本旧的完整更新包应被拒绝：$($olderFull.Result | ConvertTo-Json -Compress)" }
Write-Host '✓ 装上小更新包后，界面与版本号都是新版；比它旧的完整更新包被拒绝'

$older = Invoke-Inspect $Update
if ($older.Code -eq 0 -or $older.Result.reason -ne 'older') { throw "旧版本更新包应被拒绝：$($older.Result | ConvertTo-Json -Compress)" }
Write-Host '✓ 旧版本更新包被拒绝（不允许降级）'

# 静默卸载（与“程序和功能”中的卸载相同的命令）
$uninstaller = Join-Path $CustomDir 'Uninstall Dafeiyu.exe'
$code = Wait-Process-Only $uninstaller @('/currentuser', '/S') 300
if ($code -ne 0) { throw "卸载程序退出码 $code" }
$deadline = (Get-Date).AddMinutes(3)
while (Test-Path $script:exe) {
  if ((Get-Date) -gt $deadline) { throw '卸载后 Dafeiyu.exe 仍然存在' }
  Start-Sleep -Seconds 2
}
$left = @(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -like '大肥鱼*' })
if ($left.Count -ne 0) { throw '卸载后控制面板中仍有大肥鱼' }
if (-not (Test-Path (Join-Path $env:APPDATA 'Dafeiyu'))) { throw '卸载时不应删除用户数据（%APPDATA%\Dafeiyu）' }
Write-Host '✓ 卸载成功，用户数据保留'
Write-Host '✓ Windows 安装（自定义位置）、上传更新包升级、检查更新在线升级、只更新界面、卸载测试全部通过'
