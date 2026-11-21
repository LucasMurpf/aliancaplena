@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Instalando dependencias (pode levar alguns minutos)...
call npm install
if errorlevel 1 goto erro
echo.
echo Criando as tabelas no Neon...
set "DATABASE_URL=postgresql://neondb_owner:npg_SI2Pu6bcUrYm@ep-super-flower-b6cn7lnh.c-2.sa-east-1.aws.neon.tech/neondb?sslmode=require"
call npm run db:deploy
if errorlevel 1 goto erro
set "DATABASE_URL="
echo.
echo PRONTO! As tabelas foram criadas. Pode fechar esta janela.
pause
(goto) 2>nul & del "%~f0"
:erro
set "DATABASE_URL="
echo.
echo DEU ERRO. Tire um print desta janela e mande para o Claude.
pause
