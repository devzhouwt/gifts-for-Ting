@echo off
chcp 65001 >nul
title dev server - gifts-for-Ting
cd /d "%~dp0"
echo Starting dev server at http://localhost:5175/ ...
npm run dev -- --port 5175 --strictPort
if errorlevel 1 pause
