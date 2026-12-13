@echo off
setlocal
cd /d "%~dp0"

where g++ >nul 2>nul
if %errorlevel%==0 (
    echo Building with g++...
    g++ -std=c++17 -O2 -Wall -Wextra -mwindows main.cpp -o gol3d.exe -lopengl32 -lgdi32 -luser32
    goto done
)

where cl >nul 2>nul
if %errorlevel%==0 (
    echo Building with MSVC...
    cl /nologo /std:c++17 /O2 /EHsc main.cpp /Fe:gol3d.exe /link /SUBSYSTEM:WINDOWS
    goto done
)

echo No C++ compiler found. Install MinGW-w64 (g++) or run from a VS Developer Prompt.
exit /b 1

:done
if errorlevel 1 (
    echo Build FAILED.
    exit /b 1
)
echo Build OK: gol3d.exe
