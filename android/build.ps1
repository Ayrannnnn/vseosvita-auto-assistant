$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
$originalPath=$env:Path
try {
$jdk = ((& java -XshowSettings:properties -version 2>&1 | Select-String 'java.home =').ToString().Split('=',2)[1]).Trim()
$env:Path = "$jdk/bin;$env:Path"
$sdk = if ($env:ANDROID_HOME) {$env:ANDROID_HOME} else {"$env:LOCALAPPDATA/Android/Sdk"}
$bt = "$sdk/build-tools/35.0.0"
$api = "$sdk/platforms/android-35/android.jar"
$keys = "$env:LOCALAPPDATA/NotaSigning"
New-Item -ItemType Directory -Force build/assets,build/classes,build/dex,$keys | Out-Null
function Invoke-CheckedTool($exe,[string[]]$arguments) {
  & $exe @arguments
  if($LASTEXITCODE){throw "$exe returned $LASTEXITCODE"}
}
Invoke-CheckedTool node @('bundle.cjs')
Invoke-CheckedTool "$bt/aapt2.exe" @('compile','--dir','res','-o','build/res.zip')
Invoke-CheckedTool "$bt/aapt2.exe" @('link','-I',$api,'--manifest','AndroidManifest.xml','-A','build/assets','-o','build/plain.apk','build/res.zip')
Invoke-CheckedTool javac @('-encoding','UTF-8','-source','8','-target','8','-bootclasspath',"$api;$bt/core-lambda-stubs.jar",'-d','build/classes','Main.java')
Invoke-CheckedTool jar @('cf','build/code.jar','-C','build/classes','.')
Invoke-CheckedTool java @('-cp',"$bt/lib/d8.jar",'com.android.tools.r8.D8','--release','--lib',$api,'--min-api','26','--output','build/dex','build/code.jar')
Invoke-CheckedTool jar @('uf','build/plain.apk','-C','build/dex','classes.dex')
Invoke-CheckedTool "$bt/zipalign.exe" @('-f','4','build/plain.apk','build/aligned.apk')
$ks="$keys/nota.p12"
if (!(Test-Path "$keys/password")) {
  if(Test-Path $ks){throw 'Restore the original signing password'}
  $bytes=New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force | ConvertFrom-SecureString | Set-Content "$keys/password"
}
$env:NOTA_SIGN=[Net.NetworkCredential]::new('',(Get-Content "$keys/password" | ConvertTo-SecureString)).Password
try {
  if (!(Test-Path $ks)){
    Invoke-CheckedTool keytool @('-genkeypair','-alias','nota','-keystore',$ks,'-storetype','PKCS12','-storepass:env','NOTA_SIGN','-keypass:env','NOTA_SIGN','-keyalg','RSA','-keysize','3072','-validity','10000','-dname','CN=Nota Android')
  }
  Invoke-CheckedTool java @('-jar',"$bt/lib/apksigner.jar",'sign','--ks',$ks,'--ks-pass','env:NOTA_SIGN','--out','Nota-10.9.3.apk','build/aligned.apk')
} finally {Remove-Item Env:NOTA_SIGN}
Invoke-CheckedTool java @('-jar',"$bt/lib/apksigner.jar",'verify','--verbose','Nota-10.9.3.apk')
} finally {
  $env:Path=$originalPath
  Pop-Location
}
