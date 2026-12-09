param(
  [Parameter(Mandatory)] [string] $InputFile,
  [Parameter(Mandatory)] [string] $Directory
)

$ErrorActionPreference = 'Stop'
$voice = New-Object -ComObject SAPI.SpVoice
$token = New-Object -ComObject SAPI.SpObjectToken
$token.SetId('HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech\Voices\Tokens\TTS_MS_KO-KR_HEAMI_11.0')
$voice.Voice = $token
$voice.Rate = -1
$lines = Get-Content -LiteralPath $InputFile -Raw -Encoding UTF8 | ConvertFrom-Json
if ($lines -is [string]) { $lines = @($lines) }

for ($index = 0; $index -lt $lines.Count; $index++) {
  $stream = New-Object -ComObject SAPI.SpFileStream
  $stream.Open((Join-Path $Directory "cue-$index.wav"), 3, $false)
  try {
    $voice.AudioOutputStream = $stream
    $null = $voice.Speak($lines[$index], 16)
  } finally {
    $stream.Close()
  }
}
