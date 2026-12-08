@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Publicar atualizacao - Caixa Boate

echo ============================================================
echo    Publicar uma atualizacao do Caixa Boate (GitHub)
echo ============================================================
echo.
echo ANTES: aumente a versao em package.json (ex.: de 1.0.0 para 1.0.1)
echo e confira que o usuario/repositorio do GitHub estao certos la.
echo.

where node >nul 2>nul
if errorlevel 1 ( echo ERRO: Node.js nao instalado. https://nodejs.org && pause && exit /b 1 )

if "%GH_TOKEN%"=="" (
  set /p GH_TOKEN="Cole aqui o seu token do GitHub e aperte Enter: "
)
if "%GH_TOKEN%"=="" ( echo ERRO: sem token nao da para publicar. && pause && exit /b 1 )

echo Conferindo as dependencias (instala o que estiver faltando)...
call npm install || ( echo ERRO ao instalar dependencias. && pause && exit /b 1 )

echo.
echo Gerando e enviando para o GitHub Releases...
call npm run publicar
if errorlevel 1 ( echo. && echo ERRO ao publicar. Veja a mensagem acima. && pause && exit /b 1 )

echo.
echo ============================================================
echo    PUBLICADO! Os clientes com internet vao receber a
echo    atualizacao quando abrirem o programa.
echo ============================================================
pause
