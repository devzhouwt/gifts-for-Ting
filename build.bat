@echo off
chcp 936 >nul
title build - gifts-for-Ting
cd /d "%~dp0"

where npm >nul 2>nul
if errorlevel 1 (
  echo [错误] 未找到 npm，请先安装 Node.js。
  goto :fail
)

echo ============================================
echo   给婷婷的礼物集 · 桌面版一键打包
echo ============================================
echo.
echo [1/2] 同步依赖...
call npm install --prefer-offline --no-audit --no-fund
if errorlevel 1 goto :fail

echo.
echo [2/2] 构建 exe 与安装包（首次编译 Rust 约 3 分钟，之后约 1 分钟）...
call npm run app:build
if errorlevel 1 goto :fail

set "OUT_DIR=%~dp0src-tauri\target\release\bundle\nsis"
set "APP_EXE=%~dp0src-tauri\target\release\gifts-for-ting.exe"
if not exist "%OUT_DIR%\" (
  echo [错误] 未找到打包产物目录：%OUT_DIR%
  goto :fail
)

echo.
echo 打包完成：
echo   免安装 exe：%APP_EXE%
echo   安装包目录：%OUT_DIR%
echo.
cd /d "%OUT_DIR%"
start "" explorer.exe "%OUT_DIR%"
exit /b 0

:fail
echo.
echo 构建失败，请查看上面的错误信息。
pause
exit /b 1
