# IA Locale pour Windows, sans installation.
# 1. démarre Ollama s'il ne tourne pas ;
# 2. sert l'interface (dossier « app ») sur http://localhost:8765 ;
# 3. l'ouvre dans une fenêtre Edge dédiée (mode application) ;
# 4. s'arrête tout seul quand cette fenêtre est fermée.
param([int]$Port = 8765)

$ErrorActionPreference = 'Stop'
$AppDir  = Join-Path $PSScriptRoot 'app'
$DataDir = Join-Path $env:LOCALAPPDATA 'IALocale'
$Profil  = Join-Path $DataDir 'navigateur'
$LogFile = Join-Path $DataDir 'serveur.log'
$Url     = "http://localhost:$Port/index.html"
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

function Log($msg) { Add-Content -Path $LogFile -Value ("{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $msg) -Encoding UTF8 }

function Show-Error($msg) {
    Log "ERREUR : $msg"
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($msg, 'IA Locale', 'OK', 'Error') | Out-Null
}

function Test-Ollama {
    try { Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/version' -TimeoutSec 2 | Out-Null; return $true }
    catch { return $false }
}

function Find-Edge {
    $c = @(
        (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
        (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),
        (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\Application\msedge.exe')
    )
    foreach ($p in $c) { if ($p -and (Test-Path $p)) { return $p } }
    return $null
}

function Open-Window {
    $edge = Find-Edge
    if ($edge) {
        Start-Process -FilePath $edge -ArgumentList @("--app=$Url", "--user-data-dir=`"$Profil`"", '--no-first-run', '--no-default-browser-check') | Out-Null
        return $true
    }
    Start-Process $Url | Out-Null   # pas d'Edge : navigateur par défaut
    return $false
}

function Test-WindowOpen {
    # une fenêtre IA Locale est ouverte tant qu'un msedge utilise notre profil dédié
    $procs = Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -like "*$Profil*" }
    return [bool]$procs
}

if (-not (Test-Path (Join-Path $AppDir 'index.html'))) {
    Show-Error "Le dossier « app » est introuvable à côté de ce script. Décompresse tout le zip avant de lancer IA Locale."
    exit 1
}

# --- 1. Ollama -------------------------------------------------------------
if (-not (Test-Ollama)) {
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama app.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'),
        (Join-Path $env:ProgramFiles 'Ollama\ollama.exe')
    )
    $exe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($exe) {
        Log "démarrage d'Ollama : $exe"
        if ($exe -like '*ollama app.exe') { Start-Process -FilePath $exe | Out-Null }
        else { Start-Process -FilePath $exe -ArgumentList 'serve' -WindowStyle Hidden | Out-Null }
        for ($i = 0; $i -lt 30 -and -not (Test-Ollama); $i++) { Start-Sleep -Milliseconds 500 }
    } else {
        Log 'Ollama non installé'
        # l'interface l'indiquera aussi ; on ouvre la page de téléchargement une fois
        Start-Process 'https://ollama.com/download/windows' | Out-Null
    }
}

# --- 2. Serveur de l'interface ---------------------------------------------
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
try {
    $listener.Start()
} catch {
    # port déjà pris : très probablement IA Locale déjà lancée -> on rouvre juste la fenêtre
    Log "port $Port occupé, ouverture de la fenêtre seulement"
    Open-Window | Out-Null
    exit 0
}
Log "interface servie sur $Url"

$types = @{
    '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'; '.mjs' = 'text/javascript; charset=utf-8'
    '.css' = 'text/css; charset=utf-8'; '.json' = 'application/json'; '.png' = 'image/png'; '.svg' = 'image/svg+xml'
    '.ico' = 'image/x-icon'; '.woff2' = 'font/woff2'; '.txt' = 'text/plain; charset=utf-8'
}
$rootFull = [System.IO.Path]::GetFullPath($AppDir)

# Jeton aléatoire : seule la page servie ici le connaît (il est glissé dans index.html).
# Un autre site ouvert dans un navigateur ne peut donc pas modifier les réglages d'Ollama.
$Token = [Guid]::NewGuid().ToString('N')
$OrigineAutorisee = "http://localhost:$Port"

function Send-Json($res, [int]$code, $obj) {
    $res.StatusCode = $code
    $res.ContentType = 'application/json; charset=utf-8'
    $res.AddHeader('Cache-Control', 'no-store')
    $bytes = [Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Compress))
    $res.ContentLength64 = $bytes.Length
    $res.OutputStream.Write($bytes, 0, $bytes.Length)
}

function Restart-Ollama {
    Get-Process -Name 'ollama app', 'ollama' -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 2
    $app = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama app.exe'
    $cli = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'
    if (Test-Path $app) { Start-Process -FilePath $app | Out-Null }
    elseif (Test-Path $cli) { Start-Process -FilePath $cli -ArgumentList 'serve' -WindowStyle Hidden | Out-Null }
}

# API locale : GET / POST /local/ollama-config
function Handle-Local($ctx) {
    $req = $ctx.Request; $res = $ctx.Response
    $origineRequete = $req.Headers['Origin']
    if ($req.Headers['X-IALocale-Token'] -ne $Token -or ($origineRequete -and $origineRequete -ne $OrigineAutorisee)) {
        Send-Json $res 403 @{ error = 'accès refusé' }; return
    }
    if ($req.Url.AbsolutePath -ne '/local/ollama-config') { Send-Json $res 404 @{ error = 'introuvable' }; return }
    if ($req.HttpMethod -eq 'GET') {
        Send-Json $res 200 @{
            loadTimeout = [Environment]::GetEnvironmentVariable('OLLAMA_LOAD_TIMEOUT', 'User')
            models      = [Environment]::GetEnvironmentVariable('OLLAMA_MODELS', 'User')
            keepAlive   = [Environment]::GetEnvironmentVariable('OLLAMA_KEEP_ALIVE', 'User')
        }
        return
    }
    if ($req.HttpMethod -ne 'POST') { Send-Json $res 405 @{ error = 'méthode refusée' }; return }
    $reader = New-Object System.IO.StreamReader($req.InputStream, [Text.Encoding]::UTF8)
    $body = $reader.ReadToEnd() | ConvertFrom-Json
    $timeout = "$($body.loadTimeout)"
    $models = "$($body.models)".Trim()
    if ($timeout -notmatch '^\d{1,4}m$') { Send-Json $res 400 @{ error = 'délai invalide' }; return }
    if ($models) {
        if ($models -notmatch '^[A-Za-z]:\\' -or $models -match '[<>|"*?]' -or $models -like "$env:windir*") {
            Send-Json $res 400 @{ error = 'dossier invalide' }; return
        }
        New-Item -ItemType Directory -Force -Path $models | Out-Null
    }
    [Environment]::SetEnvironmentVariable('OLLAMA_LOAD_TIMEOUT', $timeout, 'User')
    $env:OLLAMA_LOAD_TIMEOUT = $timeout
    if ($models) { [Environment]::SetEnvironmentVariable('OLLAMA_MODELS', $models, 'User'); $env:OLLAMA_MODELS = $models }
    else { [Environment]::SetEnvironmentVariable('OLLAMA_MODELS', $null, 'User'); Remove-Item Env:\OLLAMA_MODELS -ErrorAction SilentlyContinue }
    Log "réglages Ollama : délai=$timeout dossier=$models"
    # répond d'abord, redémarre ensuite (l'interface attend qu'Ollama revienne)
    Send-Json $res 200 @{ ok = $true }
    try { $res.OutputStream.Close() } catch { }
    Restart-Ollama
}

function Send-Response($ctx) {
    $res = $ctx.Response
    try {
        $path = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath)
        if ($path.StartsWith('/local/')) { Handle-Local $ctx; return }
        if ($path -eq '/' -or $path -eq '') { $path = '/index.html' }
        $file = [System.IO.Path]::GetFullPath((Join-Path $rootFull ($path.TrimStart('/') -replace '/', '\')))
        if (-not $file.StartsWith($rootFull, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $file -PathType Leaf)) {
            $res.StatusCode = 404
            $bytes = [Text.Encoding]::UTF8.GetBytes('Introuvable')
        } else {
            $ext = [System.IO.Path]::GetExtension($file).ToLowerInvariant()
            $res.ContentType = if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' }
            $res.AddHeader('Cache-Control', 'no-cache')
            $bytes = [System.IO.File]::ReadAllBytes($file)
            if ($ext -eq '.html') {
                # glisse le jeton dans la page (lu par l'interface pour les réglages d'Ollama)
                $html = [Text.Encoding]::UTF8.GetString($bytes).Replace('</head>', "<meta name=`"ialocale-token`" content=`"$Token`"></head>")
                $bytes = [Text.Encoding]::UTF8.GetBytes($html)
            }
        }
        $res.ContentLength64 = $bytes.Length
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
    } catch {
        Log "requête : $($_.Exception.Message)"
    } finally {
        try { $res.OutputStream.Close() } catch { }
    }
}

# --- 3. Fenêtre ------------------------------------------------------------
$withEdge = Open-Window

# --- 4. Boucle : sert les fichiers, s'arrête quand la fenêtre est fermée ----
$pending = $listener.GetContextAsync()
$lastCheck = Get-Date
$graceUntil = (Get-Date).AddSeconds(20)   # laisse le temps à Edge de démarrer
try {
    while ($true) {
        if ($pending.Wait(300)) {
            Send-Response $pending.Result
            $pending = $listener.GetContextAsync()
            continue
        }
        if ($withEdge -and ((Get-Date) - $lastCheck).TotalSeconds -ge 3) {
            $lastCheck = Get-Date
            if ((Get-Date) -gt $graceUntil -and -not (Test-WindowOpen)) { Log 'fenêtre fermée, arrêt'; break }
        }
    }
} finally {
    $listener.Stop()
    $listener.Close()
}
