@echo off
setlocal
cd /d "%~dp0"
call npm install || goto failed
call npm run check:deps || goto failed
call npm test || goto failed
call npm run build || goto failed
pushd src-tauri
cargo test
set "RESULT=%ERRORLEVEL%"
popd
if not "%RESULT%"=="0" goto failed
echo Build and unit checks passed. Run native acceptance checklist in QA.md.
pause
exit /b 0
:failed
echo Verification failed. See the first error above.
pause
exit /b 1
