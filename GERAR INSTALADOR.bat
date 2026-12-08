@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Gerar instalador - Caixa Boate
echo ============================================================
echo    Gerando o instalador (.exe) do Caixa Boate
echo ============================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo ERRO: o Node.js nao esta instalado neste computador.
  echo Baixe e instale em https://nodejs.org e tente de novo.
  echo.
  pause
  exit /b 1
)

echo Conferindo as dependencias (instala o que estiver faltando). Pode demorar na primeira vez...
echo.
call npm install
if errorlevel 1 (
  echo.
  echo ERRO ao instalar as dependencias. Verifique a internet e tente de novo.
  pause
  exit /b 1
)

echo Gerando o instalador. Na primeira vez o Windows baixa uns arquivos; precisa de internet...
echo.
call npm run dist
if errorlevel 1 (
  echo.
  echo ERRO ao gerar o instalador. Veja a mensagem acima.
  pause
  exit /b 1
)

echo.
echo ============================================================
echo    PRONTO! O instalador esta na pasta "dist".
echo    O arquivo termina em "- instalador.exe".
echo ============================================================
start "" "%~dp0dist"
echo.
pause
