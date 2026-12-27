# Crée un raccourci « IA Locale » sur le bureau.
$bat  = Join-Path $PSScriptRoot 'IA-Locale.bat'
$icon = Join-Path $PSScriptRoot 'app\icone.ico'
$lnk  = Join-Path ([Environment]::GetFolderPath('Desktop')) 'IA Locale.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = $bat
$s.WorkingDirectory = $PSScriptRoot
$s.WindowStyle = 7
if (Test-Path $icon) { $s.IconLocation = $icon }
$s.Description = 'IA Locale : chat et code, en local'
$s.Save()
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.MessageBox]::Show("Raccourci créé sur le bureau : IA Locale", 'IA Locale') | Out-Null
