$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$node = (Get-Command node.exe).Source
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$temp = [IO.Path]::GetTempPath().TrimEnd('\')
$build = Join-Path $temp ('chatstudio-build-' + [Guid]::NewGuid().ToString('N'))
$stage = Join-Path $build 'app'
$zip = Join-Path $build 'payload.zip'
$compiled = Join-Path $build 'BubbleCut.exe'
$modules = Join-Path $stage 'node_modules'
New-Item -ItemType Directory -Path $modules -Force | Out-Null
try {
    Copy-Item -LiteralPath $node -Destination $stage
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Node-LICENSE.txt') -Destination $stage
    Copy-Item -LiteralPath (Join-Path $root 'public') -Destination $stage -Recurse
    Copy-Item -LiteralPath (Join-Path $root 'package.json'),(Join-Path $root 'server.js'),(Join-Path $root 'projects.js'),(Join-Path $root 'encoder.js') -Destination $stage
    Copy-Item -LiteralPath (Join-Path $root 'node_modules/playwright-core') -Destination $modules -Recurse
    Copy-Item -LiteralPath (Join-Path $root 'node_modules/mp4-muxer') -Destination $modules -Recurse
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [IO.Compression.CompressionLevel]::Optimal, $false)
    $compilerArguments = @(
        '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
        "/out:$compiled", "/resource:$zip,payload.zip", "/win32icon:$PSScriptRoot/app.ico",
        '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
        '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
        (Join-Path $PSScriptRoot 'Launcher.cs')
    )
    & $csc @compilerArguments
    if ($LASTEXITCODE -ne 0) { throw 'Launcher compilation failed.' }
    $version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
    $tag = $version -replace '^([0-9]+[.][0-9]+)[.]0$', '$1'
    $dest = Join-Path $root "BubbleCut-v$tag-win-x64.exe"
    Copy-Item -LiteralPath $compiled -Destination $dest -Force
    Write-Output "Built $dest"
} finally {
    if ((Split-Path $build -Parent) -eq $temp -and (Split-Path $build -Leaf) -like 'chatstudio-build-*') {
        Remove-Item -LiteralPath $build -Recurse -Force
    }
}
