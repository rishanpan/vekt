@echo off
cd /d "%~dp0"
call npm install || exit /b 1
call npm run check:deps || exit /b 1
call npm run tauri build
pause
