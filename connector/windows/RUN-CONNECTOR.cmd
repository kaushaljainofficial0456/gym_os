@echo off
title Barbell Connector
cd /d "%~dp0"
if not exist "node\node.exe" (
  echo Unzip the whole folder first, then open RUN-CONNECTOR.cmd inside it.
  pause
  exit /b 1
)
"node\node.exe" --disable-warning=ExperimentalWarning "app\src\cli.js" start --config "%~dp0config.json" %*
echo.
pause
