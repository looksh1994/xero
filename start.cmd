@echo off
REM Serves this folder on http://localhost:5173
REM A plain web server is required because ES modules cannot be loaded from a
REM file:// URL - the browser blocks them for security reasons.
REM
REM serve.py rather than "python -m http.server": it disables caching, so a
REM reload always picks up your latest edit instead of a stale module.
cd /d "%~dp0"
start "" http://localhost:5173/tests.html
python serve.py
