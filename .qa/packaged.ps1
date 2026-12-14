$ErrorActionPreference = "Stop"
$dir = New-Item -ItemType Directory -Path (Join-Path $PSScriptRoot ('packaged-' + [Guid]::NewGuid().ToString('N')))
$env:CHAT_PORT = "35271"
$env:CHAT_OUTPUT_DIR = $dir.FullName
$env:CHAT_DATA_DIR = $dir.FullName
$base = "http://127.0.0.1:35271"
if (Get-NetTCPConnection -LocalPort 35271 -State Listen -ErrorAction SilentlyContinue) { throw "Test port busy" }
$app = Start-Process -FilePath (Resolve-Path .\BubbleCut-v1.2-win-x64.exe) -ArgumentList '--no-browser' -WindowStyle Hidden -PassThru
try {
  for ($n=0; $n -lt 40; $n++) {
    Start-Sleep -Milliseconds 350
    try { $v = Invoke-RestMethod "$base/api/version" -TimeoutSec 1; break } catch {}
  }
  if ($v.version -ne '1.2.0') {throw "Packaged server unavailable"}
  $headers = @{Origin=$base}
  $result = Invoke-RestMethod "$base/api/projects" -Method Post -Headers $headers -Body '{"action":"create","name":"QA"}' -ContentType 'application/json'
  if (!$result.id -or !(Test-Path (Join-Path $dir.FullName projects.sqlite))) {throw "Project failed"}
  foreach ($file in @('','icons.js','studio.css','library.js','editor.js')) {
    if ((Invoke-WebRequest -UseBasicParsing "$base/$file").StatusCode -ne 200) {throw "Missing $file"}
  }
  "Packaged version $($v.version) passed"
} finally {
  $child = Get-CimInstance Win32_Process -Filter "ParentProcessId = $($app.Id) AND Name = 'node.exe'"
  if ($child) {Stop-Process -Id $child.ProcessId}
  if (!$app.WaitForExit(3500)) {Stop-Process -Id $app.Id}
}
