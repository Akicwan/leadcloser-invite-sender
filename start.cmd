@echo off
rem Starts the tester invite sender (this PC only) and opens its page.
cd /d "%~dp0"
if not exist node_modules\playwright-core (
  echo Run setup.cmd first.
  pause
  exit /b 1
)
if not exist node_modules\mailparser (
  echo Installing an update...
  call npm install --no-audit --no-fund || (
    echo npm install failed.
    pause
    exit /b 1
  )
)
node server.mjs --check || (
  pause
  exit /b 1
)
start "Tester invite sender (keep open while sending)" /min node server.mjs --open
