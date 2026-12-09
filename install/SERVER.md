# ExSecAI LAN Server

Beautiful, modern web page for distributing ExSecAI over your LAN.

## Quick Start

### Windows
```batch
serve.bat
```

### macOS / Linux
```bash
python3 serve.py
```

Or with custom port:
```bash
python3 serve.py --port 9000
```

## What It Does

1. **Serves a landing page** on port **52847** (fixed, consistent)
2. **Hosts the tarball** for download
3. **Shows installation instructions** for macOS, Linux, and Windows
4. **Theme toggle** (dark/light mode)
5. **Real-time system detection** of your LAN IP

## Access from Your LAN

Once the server starts, any machine on your LAN can visit:

```
http://<your-machine-ip>:52847
```

Example:
- `http://192.168.1.100:52847`
- `http://mycomputer.local:52847`

The port is **always 52847** by default, making it easy to share and remember.

## Features

- ✨ **Modern design** with smooth transitions
- 🌙 **Dark/Light mode** (persists in localStorage)
- 📦 **Direct download** button for the tarball
- 📄 **Step-by-step instructions** for all platforms
- 🎯 **Zero dependencies** (Python stdlib only)
- ⚡ **Single file** (serve.py)

## Requirements

- Python 3.7+
- The `exsecai-portable.tar.gz` file in the same directory as serve.py

## Troubleshooting

**"Tarball not found"** → Place `exsecai-portable.tar.gz` in the `install/` folder

**"Cannot access from LAN"** → The random port is usually accessible. If blocked by firewall, allow the range 49152-65535 on Windows:
```powershell
netsh advfirewall firewall add rule name="ExSecAI Server" dir=in action=allow protocol=tcp localport=49152-65535
```

**Want a specific port?** → `python3 serve.py --port 9000`

**Suppress the banner** → `python3 serve.py --quiet`

**What port is it using?** → Check the terminal output when the server starts. The URL is printed immediately.

## One-Liner for Background Service (macOS)

```bash
nohup python3 serve.py > /tmp/exsecai-server.log 2>&1 &
# Check the log for the actual port:
tail /tmp/exsecai-server.log
```

## Development

The entire page is embedded in `serve.py` as a single HTML string. Styling uses inline CSS. No external libraries required.

To customize the page, edit the `HTML` variable in `serve.py`.
