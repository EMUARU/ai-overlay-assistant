# whisper.cpp must run on any PC, not only on CPUs like the build machine's.
# Cargo reads GGML_NATIVE=OFF from src-tauri/.cargo/config.toml only when it is
# started in that folder, and a cached build keeps the value it was made with.
$caches = @(Get-ChildItem src-tauri/target/release/build -Recurse -Filter CMakeCache.txt |
  Where-Object { Select-String -Quiet -Path $_.FullName -Pattern '^GGML_NATIVE:' })
if ($caches.Count -eq 0) { throw "no whisper.cpp build found" }
foreach ($c in $caches) {
  if (-not (Select-String -Quiet -Path $c.FullName -Pattern '^GGML_NATIVE:\w+=OFF$')) {
    throw "built for this machine's CPU only: $($c.FullName)"
  }
}
Write-Host "$($caches.Count) whisper.cpp build(s), none tied to this CPU"
