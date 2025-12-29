@echo off
title API Bascula - Puerto 3001
color 0A
echo ========================================
echo    API BASCULA DIGITAL USB
echo    Puerto: 3001
echo    Ubicacion: C:\Servicios\api_bascula
echo ========================================
echo.
echo Iniciando servidor...
echo.

cd /d "C:\Servicios\api_bascula"
node server.js

echo.
echo ========================================
echo Servidor detenido.
echo Presione cualquier tecla para cerrar...
pause >nul
