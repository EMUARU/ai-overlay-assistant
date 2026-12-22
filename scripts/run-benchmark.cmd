@echo off
rem Whisper benchmark (#37): every model the app has downloaded, on the CPU and the GPU.
chcp 65001 >nul
cd /d "%~dp0"
whisper_bench.exe --out whisper-benchmark.md 2>whisper-benchmark.log
if errorlevel 1 type whisper-benchmark.log
echo.
echo 結果存在 %~dp0whisper-benchmark.md
pause
