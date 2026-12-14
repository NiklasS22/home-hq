# Stops Home HQ started with start.ps1 (whatever listens on ports 8080 and 8088).
Get-NetTCPConnection -LocalPort 8080, 8088 -State Listen -ErrorAction SilentlyContinue |
  Select-Object -ExpandProperty OwningProcess -Unique |
  ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue; Write-Host "Stopped process $_" }
