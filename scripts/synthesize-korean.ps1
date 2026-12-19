param(
  [Parameter(Mandatory)] [string] $InputFile,
  [Parameter(Mandatory)] [string] $Directory,
  [string] $VoiceName = "Microsoft Heami Desktop"
)

$ErrorActionPreference = 'Stop'
$voice = New-Object -ComObject SAPI.SpVoice
$tokens = $voice.GetVoices()
$token = $null
for ($i = 0; $i -lt $tokens.Count; $i++) {
  $candidate = $tokens.Item($i)
  if ($candidate.GetDescription() -eq $VoiceName -or $candidate.GetAttribute("Name") -eq $VoiceName) {
    $token = $candidate
    break
  }
}
if ($null -eq $token) { throw "SAPI voice not installed: $VoiceName" }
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
