# Kill ExSecAI Server

Stop the serve.py LAN server gracefully.

## Quick Start

### Windows

```batch
kill.bat 54829
```

Replace `54829` with the actual port shown when you started the server.

### macOS / Linux

```bash
./kill.sh 54829
```

## Usage

### Kill a Specific Port

**Windows:**
```batch
kill.bat 54829
```

**macOS/Linux:**
```bash
./kill.sh 54829
```

### Kill All Instances

**Windows:**
```batch
kill.bat --all
```

**macOS/Linux:**
```bash
./kill.sh --all
```

## How It Works

- **Windows**: Uses `netstat -ano` to find the PID on the port, then `taskkill /F` to kill it
- **macOS/Linux**: Uses `lsof -i :PORT` to find the PID, then `kill -9` to force kill

## Troubleshooting

**"No process found on port X"**
- Check that the server is actually running
- Try `kill.bat --all` to kill all Python processes running serve.py

**"Admin rights required" (Windows)**
- Run Command Prompt as Administrator
- Or run `kill.bat` from an admin prompt

**Port not specified**
- Run `kill.bat` with no arguments to see usage help

## Finding Your Port

The server always uses port **52847**, so just use:

**Windows:**
```batch
kill.bat 52847
```

**macOS/Linux:**
```bash
./kill.sh 52847
```

Or use `--all` to kill any serve.py process.
