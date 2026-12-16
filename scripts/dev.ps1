# Windows development launcher, also callable through bash dev.sh.
[CmdletBinding()]
param(
    [ValidateSet('start', 'stop', 'restart', 'status', 'logs', 'help')]
    [string]$Action = 'start',
    [switch]$KeepServices
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RepoRoot 'backend'
$RuntimeDir = Join-Path $RepoRoot '.data/dev'
$StatePath = Join-Path $RuntimeDir 'processes.json'
$Services = @('redis', 'livekit_redis', 'livekit_server', 'minio', 'minio_setup', 'mailpit')
$State = @{ backend = $null; frontend = $null }
$Lock = $null

function Save-State {
    $State | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $StatePath -Encoding UTF8
}

function Get-ManagedProcess([string]$Name) {
    $Record = $State[$Name]
    if ($null -eq $Record) { return $null }
    $Process = Get-Process -Id $Record.pid -ErrorAction SilentlyContinue
    # A saved PID alone is unsafe: Windows can reuse it for an unrelated process.
    if ($Process -and $Process.StartTime.ToUniversalTime().Ticks.ToString() -eq $Record.started) {
        return $Process
    }
    return $null
}

function Invoke-Compose([string[]]$ComposeArgs) {
    Push-Location $BackendDir
    try {
        & docker.exe compose @ComposeArgs
        if ($LASTEXITCODE -ne 0) {
            throw 'Docker Compose failed. Check Docker Desktop is running, then try again.'
        }
    } finally { Pop-Location }
}

function Test-Http([string]$Url) {
    $Response = $null
    try {
        # These probes only target loopback. System proxy settings must not reroute them.
        # Vite binds IPv4, while Windows may resolve localhost to IPv6 first.
        $ProbeUrl = [System.UriBuilder]$Url
        if ($ProbeUrl.Host -eq 'localhost') { $ProbeUrl.Host = '127.0.0.1' }
        $Request = [System.Net.HttpWebRequest]::Create($ProbeUrl.Uri)
        $Request.Proxy = $null
        $Request.Timeout = 2000
        $Request.ReadWriteTimeout = 2000
        $Request.AllowAutoRedirect = $false
        $Response = $Request.GetResponse()
        return [int]$Response.StatusCode -eq 200
    } catch { return $false } finally {
        if ($Response) { $Response.Close() }
    }
}

function Stop-Apps {
    foreach ($Name in @('frontend', 'backend')) {
        $Process = Get-ManagedProcess $Name
        if ($Process) {
            Write-Host "Stopping $Name (PID $($Process.Id))..."
            # Include the tsx watcher, its server child, and Vite's esbuild child.
            & taskkill.exe /PID $Process.Id /T /F | Out-Null
            if ($LASTEXITCODE -ne 0 -and (Get-ManagedProcess $Name)) {
                throw "Could not stop $Name. Its process record has been retained."
            }
            $Process.WaitForExit(10000) | Out-Null
        }
        $State[$Name] = $null
        Save-State
    }
}

function Start-App([string]$Name, [string]$Directory, [string]$Arguments) {
    # Hidden Node processes must not inherit Git Bash's console input handle.
    # tsx watch reads stdin for its Enter-to-restart shortcut; that handle can be
    # invalid once detached, causing an unhandled EBADF on Node 26 / Windows.
    $StandardInputPath = Join-Path $RuntimeDir "$Name.stdin"
    [System.IO.File]::WriteAllText($StandardInputPath, '')
    $Process = Start-Process -FilePath $NodePath -ArgumentList $Arguments `
        -WorkingDirectory $Directory -WindowStyle Hidden -PassThru `
        -RedirectStandardInput $StandardInputPath `
        -RedirectStandardOutput (Join-Path $RuntimeDir "$Name.log") `
        -RedirectStandardError (Join-Path $RuntimeDir "$Name.error.log")
    $State[$Name] = @{ pid = $Process.Id; started = $Process.StartTime.ToUniversalTime().Ticks.ToString() }
    Save-State
}

function Wait-App([string]$Name, [string]$Url) {
    $Deadline = [DateTime]::UtcNow.AddSeconds(60)
    do {
        if (-not (Get-ManagedProcess $Name)) {
            throw "$Name exited. Check .data/dev/$Name.log and $Name.error.log."
        }
        if (Test-Http $Url) { return }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $Deadline)
    throw "$Name was not ready within 60 seconds. Check .data/dev/$Name.log and $Name.error.log."
}

function Wait-LiveKit {
    Write-Host 'Waiting for LiveKit voice service on 7866...'
    $Deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
        if (Test-Http 'http://127.0.0.1:7866/') { return }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $Deadline)
    throw 'LiveKit is not responding on 7866; voice channels will not work. Check backend/livekit-server.yaml and run: cd backend && docker compose logs --tail 30 livekit_server'
}

function Clear-ViteCache {
    $FrontendRoot = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot 'frontend'))
    # Called only after all app ports are confirmed free; deleting a live cache breaks Vite.
    foreach ($RelativePath in @('node_modules/.vite', 'node_modules/.vite-temp')) {
        $CachePath = [System.IO.Path]::GetFullPath((Join-Path $FrontendRoot $RelativePath))
        if (-not $CachePath.StartsWith($FrontendRoot + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw 'Vite cache path is outside the frontend directory.'
        }
        if (Test-Path -LiteralPath $CachePath) {
            # Do not traverse a junction or symlink substituted for a cache or its parent.
            foreach ($CheckPath in @($FrontendRoot, (Join-Path $FrontendRoot 'node_modules'), $CachePath)) {
                if ((Get-Item -LiteralPath $CheckPath).Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
                    throw "Refusing to delete a Vite cache through a symlink/junction: $CheckPath"
                }
            }
            Write-Host "Clearing frontend/$RelativePath..."
            Remove-Item -LiteralPath $CachePath -Recurse -Force
        }
    }
}

function Show-Status {
    foreach ($Name in @('backend', 'frontend')) {
        $Process = Get-ManagedProcess $Name
        $Url = if ($Name -eq 'backend') { 'http://localhost:8778/health' } else { 'http://localhost:3001/' }
        $Health = if (Test-Http $Url) { 'responding' } else { 'not responding' }
        $Owner = if ($Process) { "managed PID $($Process.Id)" } else { 'no managed process' }
        Write-Host "${Name}: $Health; $Owner"
    }
    $VoiceHealth = if (Test-Http 'http://127.0.0.1:7866/') { 'responding' } else { 'not responding; voice channels unavailable' }
    Write-Host "LiveKit: $VoiceHealth"
    Invoke-Compose @('ps', '-a', '--format', 'table {{.Service}}\t{{.State}}\t{{.Status}}')
}

function Start-Stack {
    $BackendProcess = Get-ManagedProcess 'backend'
    $FrontendProcess = Get-ManagedProcess 'frontend'
    if ($BackendProcess -and $FrontendProcess -and
        (Test-Http 'http://localhost:8778/health') -and (Test-Http 'http://localhost:3001/')) {
        Wait-LiveKit
        Write-Host 'Already running: http://localhost:3001 (use bash dev.sh restart to restart and flush the Vite cache).'
        return
    }
    if ($BackendProcess -or $FrontendProcess) {
        throw 'A previous managed session is only partly running. Use bash dev.sh restart.'
    }

    $script:NodePath = (Get-Command node.exe -ErrorAction Stop).Source
    $script:YarnPath = (Get-Command yarn.cmd, yarn.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if (-not $YarnPath) { throw 'Yarn is not installed or is missing from PATH.' }
    Get-Command docker.exe -ErrorAction Stop | Out-Null
    foreach ($RelativePath in @(
        'sdk/node_modules/typescript/bin/tsc',
        'backend/node_modules/tsx/dist/cli.mjs',
        'frontend/node_modules/vite/bin/vite.js',
        'backend/node_modules/@refract-chat/sdk/package.json',
        'frontend/node_modules/@refract-chat/sdk/package.json',
        'backend/.env', 'backend/livekit-server.yaml'
    )) {
        if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot $RelativePath))) {
            throw "Missing $RelativePath. Follow the initial setup in website/src/docs/develop/getting-started.md first."
        }
    }

    $Listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    foreach ($Port in @(3001, 8778, 8779)) {
        if ($Listeners.Port -contains $Port) {
            throw "Port $Port is already in use outside this helper. Stop that server in its terminal first."
        }
    }
    # Check Docker before spending time rebuilding; honour backend compose overrides.
    # Include containers already restarting or paused: those are not ours to roll back.
    $PreviouslyRunning = @(Invoke-Compose @('ps', '--services'))
    $NewServices = @($Services | Where-Object { $_ -notin $PreviouslyRunning })

    Write-Host 'Building and syncing the shared SDK...'
    & $YarnPath --cwd (Join-Path $RepoRoot 'sdk') build
    if ($LASTEXITCODE -ne 0) { throw 'SDK build failed.' }
    foreach ($Package in @('backend', 'frontend')) {
        $Target = Join-Path $RepoRoot "$Package/node_modules/@refract-chat/sdk/dist"
        New-Item -ItemType Directory -Path $Target -Force | Out-Null
        Copy-Item -Path (Join-Path $RepoRoot 'sdk/dist/*') -Destination $Target -Recurse -Force
    }
    Clear-ViteCache

    # Make migrations and the server use the same development database and ports.
    $env:NODE_ENV = 'development'
    $env:SERVER_PORT = '8778'
    $env:LIVEKIT_WEBHOOK_PORT = '8779'
    try {
        Write-Host 'Starting Docker services...'
        Invoke-Compose (@('up', '-d') + $Services)
        Write-Host 'Waiting for Redis...'
        $RedisReady = $false
        $RedisDeadline = [DateTime]::UtcNow.AddSeconds(45)
        do {
            try {
                $RedisReady = @(Invoke-Compose @('exec', '-T', 'redis', 'redis-cli', 'ping')) -contains 'PONG'
            } catch { $RedisReady = $false }
            if (-not $RedisReady) { Start-Sleep -Seconds 1 }
        } while (-not $RedisReady -and [DateTime]::UtcNow -lt $RedisDeadline)
        if (-not $RedisReady) { throw 'Redis was not ready within 45 seconds.' }
        Wait-LiveKit
        Write-Host 'Applying pending development database migrations...'
        & $YarnPath --cwd $BackendDir migrate
        if ($LASTEXITCODE -ne 0) { throw 'Database migrations failed.' }

        Write-Host 'Starting backend on 8778...'
        Start-App 'backend' $BackendDir 'node_modules/tsx/dist/cli.mjs watch ./src/index.ts -w server'
        Wait-App 'backend' 'http://localhost:8778/health'
        Write-Host 'Starting frontend on 3001...'
        Start-App 'frontend' (Join-Path $RepoRoot 'frontend') 'node_modules/vite/bin/vite.js --mode development --port 3001 --strictPort --force'
        Wait-App 'frontend' 'http://localhost:3001/'
        if (-not (Get-ManagedProcess 'backend') -or -not (Test-Http 'http://localhost:8778/health')) {
            throw 'The backend stopped responding while the frontend started.'
        }
    } catch {
        $StartError = $_
        try { Stop-Apps } catch { Write-Warning $_.Exception.Message }
        # Do not take down services that were running before this failed attempt.
        if ($NewServices.Count -gt 0) {
            try { Invoke-Compose (@('stop') + $NewServices) } catch { Write-Warning $_.Exception.Message }
        }
        throw $StartError
    }

    Write-Host ''
    Write-Host 'Web app ready: http://localhost:3001'
    Write-Host 'Voice service: http://127.0.0.1:7866'
    Write-Host 'API health:    http://localhost:8778/health'
    Write-Host 'Logs:          .data/dev/ (bash dev.sh logs)'
    Write-Host 'Stop:          bash dev.sh stop'
    Write-Host 'Docker service status:'
    Invoke-Compose @('ps', '-a', '--format', 'table {{.Service}}\t{{.State}}\t{{.Status}}')
}

try {
    if ($Action -eq 'help') {
        Write-Host 'Usage: bash dev.sh [start|stop|restart|status|logs|help] [-KeepServices]'
        Write-Host 'start: build/sync SDK, flush Vite cache, start Docker/LiveKit, migrate the development DB, start API and frontend.'
        Write-Host 'stop: stop managed app processes and this project''s Docker services; retain data.'
        Write-Host '-KeepServices: leave Docker services running when stopping/restarting the apps.'
        exit 0
    }
    New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null
    try {
        $Lock = [System.IO.File]::Open((Join-Path $RuntimeDir 'launcher.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    } catch { throw 'Another dev.sh command is running. Wait for it to finish.' }
    if (Test-Path -LiteralPath $StatePath) {
        $Saved = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
        $State.backend = $Saved.backend
        $State.frontend = $Saved.frontend
    }
    switch ($Action) {
        'start' { Start-Stack }
        'stop' {
            Stop-Apps
            if (-not $KeepServices) { Invoke-Compose (@('stop') + $Services) }
            Write-Host 'Stopped. Database, uploads and Docker volumes are retained.'
        }
        'restart' {
            Stop-Apps
            if (-not $KeepServices) { Invoke-Compose (@('stop') + $Services) }
            Start-Stack
        }
        'status' { Show-Status }
        'logs' {
            Get-ChildItem -LiteralPath $RuntimeDir -Filter '*.log' | ForEach-Object {
                Write-Host "`n$($_.Name):"
                Get-Content -LiteralPath $_.FullName -Tail 30
            }
        }
    }
} catch {
    Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    if ($Lock) { $Lock.Dispose() }
}
