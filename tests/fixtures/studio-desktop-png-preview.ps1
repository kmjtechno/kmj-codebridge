$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$tokens=$null; $errors=$null
$source=Get-Content -LiteralPath 'scripts/windows/PROJECT-DESKTOP-UI.ps1' -Raw
$ast=[Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors)
if($errors.Count -ne 0){exit 2}
$fn=$ast.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'EncodeBoundedStudioPng'},$true)
if($null -eq $fn){exit 3}
function Require([bool]$ok,[string]$reason){if(!$ok){throw $reason}}
. ([scriptblock]::Create($fn.Extent.Text))
$bitmap=[Drawing.Bitmap]::new(1024,1024,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
$rect=[Drawing.Rectangle]::new(0,0,1024,1024)
$locked=$bitmap.LockBits($rect,[Drawing.Imaging.ImageLockMode]::WriteOnly,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
try{
  $bytes=New-Object byte[] (1024*1024*4)
  $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
  try{$rng.GetBytes($bytes)}finally{$rng.Dispose()}
  [Runtime.InteropServices.Marshal]::Copy($bytes,0,$locked.Scan0,$bytes.Length)
}finally{$bitmap.UnlockBits($locked)}
$stream=$null
$png=$null
try{
  $stream=EncodeBoundedStudioPng $bitmap
  if($stream.Length -le 32 -or $stream.Length -gt 1200000){exit 4}
  $png=[Drawing.Image]::FromStream($stream)
  if($png.Width -le 0 -or $png.Height -le 0 -or $png.Width -gt 1024 -or $png.Height -gt 1024){exit 5}
  if($png.Width -eq 1024 -and $png.Height -eq 1024){exit 6}
}finally{
  if($null -ne $png){$png.Dispose()}
  if($null -ne $stream){$stream.Dispose()}
  $bitmap.Dispose()
}
exit 0
