@echo off
echo ============================================================
echo  CareVault – Local HandSOS Service Launcher
echo ============================================================
echo.
echo [1/3] Stopping the dockerized handsos container...
docker stop carevault_handsos
echo.
echo [2/3] Installing Python dependencies (may take a moment)...
py -3.10 -m pip install -r services\handsos-service\requirements.txt
echo.
echo [3/3] Starting local HandSOS service...
py -3.10 services\handsos-service\app.py
pause
