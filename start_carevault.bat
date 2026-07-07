@echo off
echo ============================================================
echo  CareVault Safety Platform - Automatic Fullstack Launcher
echo ============================================================
echo.
echo [1/4] Starting Docker services...
docker-compose -f infra/docker-compose.yml up -d
echo.
echo [2/4] Seeding the PostgreSQL database...
docker exec -i ca8revault_postgres psql -U postgres -d carevault < shared\db\schema.sql
echo.
echo [3/4] Stopping dockerized handsos container to free port 5002...
docker stop carevault_handsos 
echo.
echo [4/4] Launching host HandSOS Python service in a new window...
start "CareVault HandSOS Service" py -3.10 services\handsos-service\app.py
echo.
echo ============================================================
echo  CareVault is now running!
echo  - Citizen Portal: http://localhost:8081 (or http://localhost/)
echo  - Police Dashboard: http://localhost:8080 (Police / Police@123)
echo ============================================================
echo.
pause
