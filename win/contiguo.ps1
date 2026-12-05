# contiguo.ps1 — revisar o juntar los archivos de la microSD que el cartucho necesita seguidos (Contiguo.cs).
# EmuDrive lo llama con: -Modo revisar|juntar -Unidad E -Salida resultado.json   (juntar: como administrador)
# GPL-3.0-or-later.
param([string]$Modo, [string]$Unidad, [string]$Salida)
$ErrorActionPreference = 'Stop'
try {
    Add-Type -Path (Join-Path $PSScriptRoot 'Contiguo.cs')
    $raiz = "$($Unidad):\"
    if ($Modo -eq 'juntar') { $r = [Contiguo]::Juntar($raiz) } else { $r = [Contiguo]::Revisar($raiz) }
} catch {
    $e = $_.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    $r = '{"error":' + (ConvertTo-Json ([string]$e.Message)) + '}'
}
[IO.File]::WriteAllText($Salida, $r, (New-Object Text.UTF8Encoding $false))
