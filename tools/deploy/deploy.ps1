# Deploy this demo to the demos host (see tools/deploy/README.md):
#
#   ./tools/deploy/deploy.ps1                 # build, then upload what changed
#   ./tools/deploy/deploy.ps1 -SkipBuild      # upload dist/ and public/content/ as they are now
#   ./tools/deploy/deploy.ps1 -DryRun         # list what would be sent and deleted, change nothing
#
# Lands in /srv/demos/<Stamp>/<Name>/ on the host, served at https://<Server>/demos/<Stamp>/<Name>/.
# The stamp is the year and month the demo was first published: keep it on redeploys so its URL stays put.
#
# Needs only PuTTY's plink with the host's key loaded in Pageant, and Windows' own tar.exe.
# Not rsync: cwRsync is a Cygwin build, and neither plink nor Windows OpenSSH can read the pipes it gives
# its transport. So this does rsync's job by hand: it compares path, size and modification time with the
# host's copy, sends the new and changed files as one tar stream through plink (tar keeps their times,
# so the next run sees them as equal), and deletes on the host what is gone here.
param(
    [string]$Name = 'bistro',
    [string]$Stamp = '2026/12',
    [string]$Server = 'server2.company-named.com',
    [string]$User = 'root',
    [string]$Root = '/srv/demos',
    [switch]$SkipBuild,
    [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if ($Stamp -notmatch '^\d{4}/\d{2}$') { throw "-Stamp must be yyyy/MM, got '$Stamp'" }
if ($Name -notmatch '^[a-z0-9][a-z0-9-]*$') { throw "-Name must be lower-case letters, digits and dashes, got '$Name'" }
$remote = "$Root/$Stamp/$Name"
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'

# The host's key, pinned: plink needs no interactive first connection (PuTTY caches host keys per name).
$hostKey = 'SHA256:l8tzm+H+0sBQaNyxCGyvX636uY+eGrjGQmPOt0R5rk4'
$plink = @('-batch', '-agent', '-hostkey', $hostKey, '-l', $User, $Server)
function Invoke-Remote([string]$command) {
    $out = & plink @plink $command
    if ($LASTEXITCODE -ne 0) { throw "remote command failed ($LASTEXITCODE): $command" }
    $out
}
# cmd.exe's pipe carries bytes as they are; plink reads it without trouble.
function Invoke-Piped([string]$pipeline) {
    cmd /d /c $pipeline
    if ($LASTEXITCODE -ne 0) { throw "failed ($LASTEXITCODE): $pipeline" }
}

if (-not (Test-Path (Join-Path $repo 'public\content\manifest.json'))) {
    throw 'public/content/ is empty: run the bake first (README: Pipeline)'
}

if (-not $SkipBuild) {
    Push-Location $repo
    try {
        # public/ holds only the baked content (2 GB): it is sent from there, not copied into dist/ first.
        $env:BISTRO_COPY_PUBLIC = '0'
        npm run build
        if ($LASTEXITCODE -ne 0) { throw 'build failed' }
    } finally {
        Remove-Item Env:BISTRO_COPY_PUBLIC -ErrorAction SilentlyContinue
        Pop-Location
    }
}

# What the demo's folder should hold, by path relative to it: the app (dist/, less any content/ a plain
# build copied in) and the baked content (public/content/ -> content/). Each tar runs in its own root.
$epoch = [DateTime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
$local = @{}
foreach ($set in @(@{ Root = 'dist'; Under = '' }, @{ Root = 'public'; Under = 'content' })) {
    $root = Join-Path $repo $set.Root
    $from = if ($set.Under) { Join-Path $root $set.Under } else { $root }
    foreach ($f in Get-ChildItem -LiteralPath $from -Recurse -File) {
        $rel = $f.FullName.Substring($root.Length + 1) -replace '\\', '/'
        if (-not $set.Under -and $rel -like 'content/*') { continue }
        $local[$rel] = [pscustomobject]@{
            Root  = $set.Root
            Size  = $f.Length
            MTime = [int64][Math]::Floor(($f.LastWriteTimeUtc - $epoch).TotalSeconds)
        }
    }
}

Write-Host "comparing with ${Server}:$remote"
$there = @{}
foreach ($line in Invoke-Remote "mkdir -p '$remote' && cd '$remote' && find . -type f -printf '%P\t%s\t%T@\n'") {
    $path, $size, $time = $line -split "`t"
    $there[$path] = [pscustomobject]@{ Size = [int64]$size; MTime = [int64][Math]::Floor([double]$time) }
}

$send = @($local.Keys | Where-Object {
    $t = $there[$_]; $l = $local[$_]
    -not $t -or $t.Size -ne $l.Size -or $t.MTime -ne $l.MTime
} | Sort-Object)
$delete = @($there.Keys | Where-Object { -not $local.ContainsKey($_) } | Sort-Object)
$bytes = ($send | ForEach-Object { $local[$_].Size } | Measure-Object -Sum).Sum
Write-Host ("{0} files here, {1} there: sending {2} ({3:N1} MB), deleting {4}" -f $local.Count, $there.Count, $send.Count, ($bytes / 1MB), $delete.Count)

if ($DryRun) {
    $send | ForEach-Object { "send    $_" }
    $delete | ForEach-Object { "delete  $_" }
    return
}

$scratch = New-Item -ItemType Directory -Force (Join-Path ([IO.Path]::GetTempPath()) "demo-deploy-$Name")
$utf8 = [Text.UTF8Encoding]::new($false)
try {
    foreach ($group in $send | Group-Object { $local[$_].Root }) {
        $list = Join-Path $scratch "$($group.Name).txt"
        [IO.File]::WriteAllText($list, (($group.Group -join "`n") + "`n"), $utf8)
        Write-Host "sending $($group.Count) files from $($group.Name)/"
        Invoke-Piped "`"$tar`" -cf - -C `"$(Join-Path $repo $group.Name)`" -T `"$list`" | plink $($plink -join ' ') `"tar -xf - -C '$remote' --no-same-owner`""
    }
    if ($delete.Count) {
        $list = Join-Path $scratch 'delete.txt'
        [IO.File]::WriteAllText($list, (($delete -join "`0") + "`0"), $utf8)
        Write-Host "deleting $($delete.Count) files"
        Invoke-Piped "plink $($plink -join ' ') `"cd '$remote' && xargs -0 rm -f -- && find . -mindepth 1 -type d -empty -delete`" < `"$list`""
    }
    # nginx in the demos container reads as its own user.
    Invoke-Remote "chmod -R u+rwX,go+rX-w '$remote'" | Out-Null
} finally {
    Remove-Item -Recurse -Force $scratch
}

Write-Host "done: https://$Server/demos/$Stamp/$Name/"
