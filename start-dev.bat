@echo off
title Be Bo Fanpage Studio - DEV (Port 6969)
cd /d "%~dp0"
start "" "http://127.0.0.1:6969"
node dev-watch.js
pause
