@echo off
cd /d "%~dp0"
start "" http://localhost:3210
node server.js
if errorlevel 1 pause
