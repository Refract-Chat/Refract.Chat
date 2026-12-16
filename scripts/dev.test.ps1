# Exercise the launcher's real process creation without Docker or the development database.
$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$FixtureParent = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot 'test-files'))
$FixtureRoot = Join-Path $FixtureParent ("dev-launcher-test-" + [Guid]::NewGuid().ToString('N'))
$RuntimeDir = Join-Path $FixtureRoot 'runtime'
$StatePath = Join-Path $RuntimeDir 'processes.json'
$State = @{}
$NodePath = (Get-Command node.exe -ErrorAction Stop).Source

# Load only the production functions under test; never run the launcher's startup/migrations.
$ParseTokens = $null
$ParseErrors = $null
$Launcher = [System.Management.Automation.Language.Parser]::ParseFile(
    (Join-Path $PSScriptRoot 'dev.ps1'), [ref]$ParseTokens, [ref]$ParseErrors
)
if ($ParseErrors.Count) { throw 'The development launcher has syntax errors.' }
foreach ($Name in @('Save-State', 'Get-ManagedProcess', 'Start-App')) {
    $Definition = $Launcher.FindAll({
        param($Ast)
        $Ast -is [System.Management.Automation.Language.FunctionDefinitionAst]
    }, $false) | Where-Object Name -eq $Name
    if (-not $Definition) { throw "Missing launcher function: $Name" }
    . ([ScriptBlock]::Create($Definition.Extent.Text))
}

function Wait-Output([string]$Name, [string]$Expected) {
    $Deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        $Output = Get-Content -LiteralPath (Join-Path $RuntimeDir "$Name.log") -Raw -ErrorAction SilentlyContinue
        $Errors = Get-Content -LiteralPath (Join-Path $RuntimeDir "$Name.error.log") -Raw -ErrorAction SilentlyContinue
        if ($Errors -match 'EBADF') { throw "${Name}: $Errors" }
        if (-not (Get-ManagedProcess $Name)) { throw "$Name exited before $Expected. $Errors" }
        if ($Output -and $Output.Contains($Expected)) { return }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $Deadline)
    throw "Timed out waiting for $Name to report $Expected. $Errors"
}

try {
    New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null
    $Probe = Join-Path $FixtureRoot 'stdin.cjs'
    [System.IO.File]::WriteAllText($Probe, @'
process.stdin.on("end", () => console.log("STDIN_EOF"));
process.stdin.resume();
setInterval(() => {}, 1000);
'@)
    Start-App 'stdin' $FixtureRoot 'stdin.cjs'
    Wait-Output 'stdin' 'STDIN_EOF'
    Write-Host 'PASS: background Node reads stdin to EOF without EBADF.'

    $Watch = Join-Path $FixtureRoot 'watch.ts'
    $Tsx = Join-Path $RepoRoot 'backend/node_modules/tsx/dist/cli.mjs'
    [System.IO.File]::WriteAllText($Watch, 'console.log("WATCH_V1"); setInterval(() => {}, 1000);')
    Start-App 'watcher' $FixtureRoot ('"' + $Tsx + '" watch --clear-screen=false "' + $Watch + '"')
    Wait-Output 'watcher' 'WATCH_V1'
    [System.IO.File]::WriteAllText($Watch, 'console.log("WATCH_V2"); setInterval(() => {}, 1000);')
    Wait-Output 'watcher' 'WATCH_V2'
    Write-Host 'PASS: tsx watch stays alive and reloads after a file change.'

    $Listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
    try {
        $Listener.Start()
        $Port = $Listener.LocalEndpoint.Port
    } finally { $Listener.Stop() }
    [System.IO.File]::WriteAllText((Join-Path $FixtureRoot 'index.html'), '<title>DEV_LAUNCHER_PROBE</title>')
    $Vite = Join-Path $RepoRoot 'frontend/node_modules/vite/bin/vite.js'
    Start-App 'frontend' $FixtureRoot ('"' + $Vite + '" --host 127.0.0.1 --port ' + $Port + ' --strictPort')
    Wait-Output 'frontend' "http://127.0.0.1:$Port/"
    $Request = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$Port/")
    $Request.Proxy = $null
    $Request.Timeout = 5000
    $Response = $Request.GetResponse()
    try {
        if ([int]$Response.StatusCode -ne 200) { throw 'Vite did not serve the fixture.' }
    } finally { $Response.Close() }
    if (-not (Get-ManagedProcess 'frontend')) { throw 'Vite stopped after its input reached EOF.' }
    Write-Host 'PASS: background Vite remains running and serves HTTP.'
} finally {
    foreach ($Name in @($State.Keys)) {
        $Managed = Get-ManagedProcess $Name
        if ($Managed) {
            & taskkill.exe /PID $Managed.Id /T /F | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "Could not stop test process $Name; fixture retained at $FixtureRoot." }
            $Managed.WaitForExit(10000) | Out-Null
        }
    }
    $ResolvedFixture = [System.IO.Path]::GetFullPath($FixtureRoot)
    if (-not $ResolvedFixture.StartsWith($FixtureParent + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw 'Test cleanup target is outside test-files.'
    }
    if (Test-Path -LiteralPath $ResolvedFixture) { Remove-Item -LiteralPath $ResolvedFixture -Recurse -Force }
}
