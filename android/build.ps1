param(
  [string]$App = 'D:\AiSpace\DSH\android-app',
  [string]$Sdk = 'D:\AiSpace\DSH\android-sdk'
)
$ErrorActionPreference = 'Stop'
$bt  = Join-Path $Sdk 'build-tools\android-14'
$jar = Join-Path $Sdk 'platform\android-35\android.jar'
$b   = Join-Path $App 'build'

if (Test-Path $b) { Remove-Item $b -Recurse -Force }
New-Item -ItemType Directory -Force -Path "$b\gen", "$b\classes", "$b\dex" | Out-Null

& "$bt\aapt2.exe" compile --dir "$App\res" -o "$b\res.zip"
& "$bt\aapt2.exe" link -o "$b\base.apk" -I $jar --manifest "$App\AndroidManifest.xml" "$b\res.zip" --java "$b\gen" --min-sdk-version 26 --target-sdk-version 35 --version-code 1 --version-name 1.0

$src = @()
Get-ChildItem "$App\java" -Recurse -Filter "*.java" | ForEach-Object { $src += $_.FullName }
Get-ChildItem "$b\gen" -Recurse -Filter "*.java" | ForEach-Object { $src += $_.FullName }
$src -join "`n" | Set-Content "$b\sources.txt" -Encoding ASCII
& javac --release 8 -cp $jar -d "$b\classes" "@$b\sources.txt"

$classes = Get-ChildItem "$b\classes" -Recurse -Filter "*.class" | ForEach-Object { $_.FullName }
& "$bt\d8.bat" --lib $jar --min-api 26 --output "$b\dex" $classes

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open("$b\base.apk", 'Update')
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$b\dex\classes.dex", 'classes.dex') | Out-Null
$zip.Dispose()

& "$bt\zipalign.exe" -f -p 4 "$b\base.apk" "$b\aligned.apk"
$ks = "$App\release.jks"
$out = "$App\shanxi-trip-assistant.apk"
& "$bt\apksigner.bat" sign --ks $ks --ks-pass pass:shanxi2027 --key-pass pass:shanxi2027 --v1-signing-enabled true --v2-signing-enabled true --out $out "$b\aligned.apk"
Write-Output ("built " + (Get-Item $out).Length + " bytes")
