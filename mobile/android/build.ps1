# Requires PowerShell 7, Android SDK 34, JDK 17, Gradle 8.8 and a synced uv project.
[CmdletBinding()]
param(
    [string]$GradleExe,
    [string]$Jdk,
    [switch]$Offline,
    [switch]$IsolatedBuild,
    [switch]$SkipLint,
    [switch]$TestOnly
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$signing = Join-Path (Split-Path $root -Parent) 'work/android'
$work = $signing
if ($IsolatedBuild) {
    $work = Join-Path (Split-Path $root -Parent) 'work/android29'
    # Reuse the local dependency cache read-only without changing the previous staging tree.
    if (Test-Path -LiteralPath "$signing\gradle\caches\modules-2") {
        $env:GRADLE_RO_DEP_CACHE = "$signing\gradle\caches"
    }
}
$output = Join-Path (Split-Path $root -Parent) 'outputs'
if (-not $GradleExe) {
    $gradleFolder = Join-Path $HOME '.gradle/wrapper/dists/gradle-8.8-bin'
    $GradleExe = Get-ChildItem $gradleFolder -Recurse -Filter gradle.bat -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
    if (-not $GradleExe) { $GradleExe = (Get-Command gradle.bat).Source }
}
if (-not $Jdk) {
    $Jdk = "$env:ProgramFiles\Zulu\zulu-17"
    if (-not (Test-Path "$Jdk\bin\keytool.exe")) { $Jdk = $env:JAVA_HOME }
}
$uv = "$HOME\.local\bin\uv.exe"
if (-not (Test-Path $uv)) { $uv = (Get-Command uv.exe).Source }
[IO.Directory]::CreateDirectory($work) | Out-Null
$env:JAVA_HOME = $Jdk
$env:UV_CACHE_DIR = "$work\uv"
$env:ANDROID_USER_HOME = "$work\.android"
$env:GRADLE_USER_HOME = "$work\gradle"
$env:TEMP = $work
$env:TMP = $work
$env:GRADLE_OPTS = "-Duser.home=""$work"""
if ($env:HTTPS_PROXY) {
    $proxy = [Uri]$env:HTTPS_PROXY
    if ($proxy.Scheme -eq "http" -and $proxy.Host -and $proxy.Port -gt 0) {
        $env:GRADLE_OPTS += " -Dhttps.proxyHost=$($proxy.Host) -Dhttps.proxyPort=$($proxy.Port) -Dhttp.proxyHost=$($proxy.Host) -Dhttp.proxyPort=$($proxy.Port)"
    }
}
if (-not (Test-Path "$env:ANDROID_HOME\platforms\android-34\android.jar")) { throw "Android SDK platform 34 is required" }
$tools = "$env:ANDROID_HOME\build-tools\34.0.0"
if (-not (Test-Path "$tools\apksigner.bat")) { throw "Android SDK Build Tools 34.0.0 required" }
$keystore = Join-Path $signing 'assistant.p12'
$secret = Join-Path $signing 'assistant.dpapi'
if ($IsolatedBuild -and (-not (Test-Path -LiteralPath $keystore) -or -not (Test-Path -LiteralPath $secret))) {
    throw 'The isolated build requires an existing signing identity.'
}
$previous = Join-Path $output '浙师大综合教务助手-2.7.0.apk'
if (-not (Test-Path -LiteralPath $previous -PathType Leaf)) {
    $previous = Join-Path $output '浙师大综合教务助手-2.6.0.apk'
}
if (-not (Test-Path -LiteralPath $previous -PathType Leaf)) {
    $previous = Join-Path $output '浙师大综合教务助手-2.5.2.apk'
}
if (-not (Test-Path -LiteralPath $previous -PathType Leaf)) {
    $previous = Join-Path $output '浙师大综合教务助手-2.5.1.apk'
}
if (-not (Test-Path -LiteralPath $previous -PathType Leaf)) {
    $previous = Join-Path $output '浙师大综合教务助手-2.5.apk'
}

# With a previous local release, never silently create an incompatible signing key.
function Get-AssistantSigningDigest([string] $ApkPath) {
    $certs = & "$tools\apksigner.bat" verify --print-certs $ApkPath
    if ($LASTEXITCODE) { throw 'Cannot verify the APK signing certificate.' }
    $lines = @($certs | Select-String '^Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]{64})$')
    if ($lines.Count -ne 1) { throw 'Expected one APK signing certificate.' }
    return $lines[0].Matches[0].Groups[1].Value
}

$previousDigest = $null
if (Test-Path -LiteralPath $previous -PathType Leaf) {
    $previousDigest = Get-AssistantSigningDigest $previous
}
if (-not (Test-Path -LiteralPath $keystore) -and ($previousDigest -or (Test-Path -LiteralPath $secret))) {
    throw 'Restore the existing signing keystore before building an upgrade.'
}
Push-Location $PSScriptRoot
try {
    $leaseTests = Join-Path $work 'lease-tests'
    [IO.Directory]::CreateDirectory($leaseTests) | Out-Null
    & "$Jdk\bin\javac.exe" -encoding UTF-8 -d $leaseTests `
        'src/main/java/cn/local/zjnu/assistant/WatchLease.java' `
        'src/test/java/cn/local/zjnu/assistant/WatchLeaseTest.java' `
        'src/main/java/cn/local/zjnu/assistant/CampusLinks.java' `
        'src/test/java/cn/local/zjnu/assistant/CampusLinksTest.java'
    if ($LASTEXITCODE) { throw 'Host test compilation failed' }
    & "$Jdk\bin\java.exe" -ea -cp $leaseTests cn.local.zjnu.assistant.WatchLeaseTest
    if ($LASTEXITCODE) { throw 'Watch lease test failed' }
    & "$Jdk\bin\java.exe" -ea -cp $leaseTests cn.local.zjnu.assistant.CampusLinksTest
    if ($LASTEXITCODE) { throw 'Campus link test failed' }
    if (-not (Test-Path -LiteralPath $secret)) {
        if (Test-Path -LiteralPath $keystore) { throw 'Existing key is missing its DPAPI secret. Restore it before building.' }
        $password = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
        $password | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString |
            Set-Content -LiteralPath $secret -Encoding ascii
        $password = $null
    }
    $protected = Get-Content -LiteralPath $secret | ConvertTo-SecureString
    $env:ZJNU_APK_SECRET = [Net.NetworkCredential]::new('', $protected).Password
    if (-not (Test-Path -LiteralPath $keystore)) {
        & "$Jdk\bin\keytool.exe" -genkeypair -keystore $keystore -storetype PKCS12 -storepass:env ZJNU_APK_SECRET -alias assistant -keypass:env ZJNU_APK_SECRET -dname "CN=ZJNU Assistant Local Build" -keyalg RSA -keysize 3072 -validity 10000
        if ($LASTEXITCODE) { throw 'Could not create a local signing key' }
    }
    & $uv run --project $root --no-sync python stage.py $work
    if ($LASTEXITCODE) { throw 'Python staging failed' }
    $options = @("--project-cache-dir", "$work\cache", "-Pstage=$work", "-PkeyStorePath=$keystore", "-PuvPath=$uv", "--console", "plain",
                 "--max-workers", "10", "-Dorg.gradle.jvmargs=-Xmx2048m -Duser.home=$work")
    if ($IsolatedBuild) { $options += '--no-daemon' }
    if ($Offline) { $options += '--offline' }
    if ($SkipLint) { $options += @('-x', 'lintVitalRelease') }
    & $GradleExe @options assembleRelease
    if ($LASTEXITCODE) { throw 'Gradle failed' }
    $apk = Join-Path $work 'build/outputs/apk/release/ZJNUAssistant-release.apk'
    & "$tools\apksigner.bat" verify --verbose $apk
    if ($LASTEXITCODE) { throw 'Invalid signature' }
    $badging = & "$tools\aapt.exe" dump badging $apk
    if ($LASTEXITCODE -or -not ($badging -match "^package: name='cn\.local\.zjnu\.assistant' versionCode='31' versionName='2\.9\.0'")) {
        throw 'Expected cn.local.zjnu.assistant version 2.9.0 (31).'
    }
    if ($previousDigest -and (Get-AssistantSigningDigest $apk) -ne $previousDigest) {
        throw 'Signing certificate differs from the previous release. Cannot install as an update.'
    }
    & "$tools\zipalign.exe" -c 4 $apk
    if ($LASTEXITCODE) { throw 'Invalid APK alignment' }
    & $uv run --project $root --no-sync python -I -S verify.py $apk
    if ($LASTEXITCODE) { throw 'Offline APK integration checks failed' }
    if (-not $TestOnly) {
        [IO.Directory]::CreateDirectory($output) | Out-Null
        $target = Join-Path $output '浙师大综合教务助手-2.9.0.apk'
        Copy-Item -LiteralPath $apk -Destination $target -Force
        Get-FileHash -LiteralPath $target -Algorithm SHA256
    }
} finally {
    $env:ZJNU_APK_SECRET = $null
    Pop-Location
}
