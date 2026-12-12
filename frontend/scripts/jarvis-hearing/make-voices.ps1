# Jarvis hearing check, step 1: each request in requests.json as its own
# WAV (16 kHz mono), spoken by Windows' own voices (David, Zira).
#   powershell -File scripts/jarvis-hearing/make-voices.ps1 [-Out <folder>]
# The audio goes outside the repo (default: %TEMP%\jarvis-hearing).
param([string]$Out = (Join-Path $env:TEMP 'jarvis-hearing'))
Add-Type -AssemblyName System.Speech
New-Item -ItemType Directory -Force $Out | Out-Null
$list = Get-Content (Join-Path $PSScriptRoot 'requests.json') -Raw | ConvertFrom-Json
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
foreach ($u in $list) {
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $s.SelectVoice($u.voice); $s.Rate = [int]$u.rate
  $s.SetOutputToWaveFile((Join-Path $Out ("voice_" + $u.id + ".wav")), $fmt)
  $s.SpeakSsml('<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US">' + $u.ssml + '</speak>')
  $s.SetOutputToNull(); $s.Dispose()
}
"Made $($list.Count) voices in $Out"
