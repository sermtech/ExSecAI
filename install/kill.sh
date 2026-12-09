#!/bin/bash
# ExSecAI LAN Server Killer
# Kills the serve.py process running on a specified port (or all instances)

if [ -z "$1" ]; then
    echo ""
    echo "============================================================"
    echo "  ExSecAI Server Killer"
    echo "============================================================"
    echo ""
    echo "Usage:"
    echo "  ./kill.sh 52847          [Kill server on default port]"
    echo "  ./kill.sh PORT           [Kill server on specific port]"
    echo "  ./kill.sh --all          [Kill all serve.py instances]"
    echo "  ./kill.sh                [Show this help]"
    echo ""
    exit 0
fi

if [ "$1" == "--all" ]; then
    echo "Killing all serve.py instances..."
    pkill -f "python.*serve.py" 2>/dev/null || true
    echo "Done."
    exit 0
fi

PORT=$1

echo "Searching for process on port $PORT..."
echo ""

# macOS uses -p flag, Linux uses -tlnp
if [[ "$OSTYPE" == "darwin"* ]]; then
    # macOS
    PID=$(lsof -i :$PORT -t 2>/dev/null | head -n 1)
else
    # Linux
    PID=$(lsof -i :$PORT -t 2>/dev/null | head -n 1)
fi

if [ -z "$PID" ]; then
    echo "ERROR: No process found on port $PORT"
    echo ""
    echo "Try --all to kill all serve.py instances"
    exit 1
fi

echo "Found PID: $PID on port $PORT"
kill -9 $PID 2>/dev/null

if [ $? -eq 0 ]; then
    echo ""
    echo "SUCCESS: Process killed"
else
    echo ""
    echo "ERROR: Could not kill process"
    exit 1
fi
