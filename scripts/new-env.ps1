# Writes .env with random passwords. Used by start-docker-windows.bat.
function Secret { $b = New-Object byte[] 24; $r = [Security.Cryptography.RandomNumberGenerator]::Create(); $r.GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') }) }
$root = Split-Path $PSScriptRoot
$text = [IO.File]::ReadAllText("$root\.env.example") + "`n# Written by start-docker-windows.bat`nPOSTGRES_PASSWORD=$(Secret)`nMAIL_SECRET=$(Secret)`n"
[IO.File]::WriteAllText("$root\.env", $text)
