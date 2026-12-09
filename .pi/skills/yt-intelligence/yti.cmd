@echo off
set "SKILL_DIR=%~dp0"
set "SKILL_DIR=%SKILL_DIR:~0,-1%"
uv --directory "%SKILL_DIR%" run python -X utf8 scripts/transcriptai.py %*
