@echo off
rem One-time setup: installs what the tool needs, creates config.json and a Desktop shortcut.
cd /d "%~dp0"
where node >nul 2>nul || (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and run setup.cmd again.
  pause
  exit /b 1
)
where npm >nul 2>nul || (
  echo npm was not found. Reinstall Node.js from https://nodejs.org and run setup.cmd again.
  pause
  exit /b 1
)
echo Installing...
call npm install --no-audit --no-fund || (
  echo npm install failed.
  pause
  exit /b 1
)
if not exist data mkdir data
if not exist config.json (
  copy config.example.json config.json >nul
  echo Created config.json. Open it and set "sender" and "invite" before starting.
)
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s = New-Object -ComObject WScript.Shell; $l = $s.CreateShortcut([Environment]::GetFolderPath('Desktop') + '\LeadCloser Invite Sender.lnk'); $l.TargetPath = '%~dp0start.cmd'; $l.WorkingDirectory = '%~dp0'; $l.WindowStyle = 7; $l.Description = 'Send the LeadCloser tester invite (this PC only)'; $l.Save()"
echo.
echo Done. Next: edit config.json, then double-click "LeadCloser Invite Sender" on your Desktop.
pause
