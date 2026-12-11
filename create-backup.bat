cd /d "F:\True Diet APP DEVELOPMENT\server"
pg_dump -h 127.0.0.1 -U postgres -d truediet --column-inserts --data-only > "backup-truediet- production-%.sql" 2>NUL
if %errorlevel% == 0 (
    echo Backup created successfully
) else (
    echo Backup failed
)