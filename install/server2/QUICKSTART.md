# 🚀 File Share Server - Quick Start

## Port: **8965** (High-numbered, less likely to conflict)

---

## 📌 Start the Server

**Windows (Double-click):**
```
start.bat
```

**Or manually:**
```bash
cd server2
python server.py
```

**Access:**
- Local: http://localhost:8965
- Network: http://192.168.1.50:8965

---

## 🛑 Stop the Server

**Windows (Double-click):**
```
kill.bat
```

**Or manually:**
- Press `Ctrl+C` in the server terminal
- Or use `kill.bat` to forcefully stop any process on port 8965

---

## 📤 Upload Files

1. Open http://localhost:8965
2. Drag & drop files (multiple files supported)
3. Click 🔗 to copy share link
4. Share the link with anyone!

**For folders**: Zip them first, then upload the .zip file

---

## 🌐 Share with Others

**On your WiFi network:**
- Tell them: http://YOUR_IP:8965
- Find your IP: `ipconfig` (Windows) or `ifconfig` (Mac/Linux)

**From anywhere (Internet):**
```bash
ngrok http 8965
```
Share the ngrok URL they give you.

---

## 📋 Files

| File | Purpose |
|------|---------|
| `start.bat` | Start the server |
| `kill.bat` | Stop any process on port 8965 |
| `server.py` | Main server code |
| `USAGE.md` | Full user guide |
| `README.md` | Technical docs |

---

## ⚡ Troubleshooting

**Port in use?**
```bash
kill.bat
```

**Can't access from phone?**
- Check firewall allows port 8965
- Use correct IP address
- Ensure same WiFi network

---

That's it! 🎉
