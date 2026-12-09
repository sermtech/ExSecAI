# File Share Server

A self-contained Python web server with a premium command-center UI for sharing files via drag-and-drop or standard browser upload. Anyone with access to the server URL can upload files and get instant shareable links.

## Features

✅ **Drag & Drop** - Upload multiple files by dragging them into the browser  
✅ **Zip Support** - Upload .zip files (zip your folders first)  
✅ **Shareable Links** - Each upload gets a unique shareable URL  
✅ **No Authentication Required** - Simple, open access for anyone on your network  
✅ **Modern Midnight-Glass UI** - Premium SaaS-style command center and polished share pages  
✅ **Responsive Design** - Works on desktop and mobile devices  
✅ **File Management** - View, download, and delete uploaded files  

## Quick Start

### 1. Install Dependencies

```bash
cd server2
pip install -r requirements.txt
```

### 2. Run the Server

```bash
python server.py
```

The server will start on **http://localhost:8965**

### 3. Access from Other Devices

The server binds to `0.0.0.0`, so it's accessible from any device on your network:

- **Local**: http://localhost:8965
- **Network**: http://YOUR_IP_ADDRESS:8965

Find your IP address:
- **Windows**: `ipconfig`
- **macOS/Linux**: `ifconfig` or `ip addr`

## Usage

### Uploading Files

1. Open http://localhost:8965 in your browser
2. Drag files directly onto the hero upload area, or use the standard browser upload form
3. Files are added to the command-center library and assigned shareable links
4. Copy the link and share it with anyone!

### Uploading Folders

**Zip your folder first**, then upload the .zip file:
- Right-click folder → Send to → Compressed (zipped) folder (Windows)
- Or: `zip -r myfolder.zip myfolder/` (macOS/Linux)
- Then drag the .zip file to upload

### Downloading Files

Anyone with the share link can:
- View file details (name, size, upload date)
- Download the file directly
- Copy the link to share with others

## Network Access (Remote Sharing)

### Option 1: Port Forwarding (Router)

1. Find your router's admin page (usually 192.168.1.1)
2. Set up port forwarding for port **8965** to your computer's local IP
3. Use your public IP: http://YOUR_PUBLIC_IP:8965

### Option 2: Ngrok (Easiest for Temporary Sharing)

```bash
# Install ngrok
npm install -g ngrok

# Run ngrok
ngrok http 8965
```

Ngrok will give you a public URL like `https://abc123.ngrok.io` that you can share anywhere!

### Option 3: Cloud Deployment

Deploy to a cloud provider:
- **Render.com** (Free tier available)
- **Railway.app** (Free tier available)
- **Heroku** (Paid)

## Configuration

Edit `server.py` to customize:

```python
# Maximum upload size (default: 500MB)
app.config['MAX_CONTENT_LENGTH'] = 500 * 1024 * 1024

# Server port (default: 8965)
app.run(host='0.0.0.0', port=8965, debug=False)
```

## File Structure

```
server2/
├── server.py              # Main Flask server
├── start.bat             # Windows start script
├── kill.bat              # Windows kill script
├── requirements.txt      # Python dependencies
├── README.md             # This file
├── USAGE.md              # User guide
├── QUICKSTART.md         # Quick reference
├── uploads/              # Uploaded files storage
│   ├── files/           # Individual files
│   ├── folders/         # Zipped folders
│   └── .metadata.json   # File metadata (auto-created)
├── static/
│   ├── style.css        # Stylesheet
│   └── app.js           # Frontend JavaScript
└── templates/
    ├── index.html       # Main page
    ├── share.html       # Share page template
    └── not_found.html   # 404 template
```

## Security Notes

⚠️ **This server has NO authentication by default** - anyone who knows the URL can upload and delete files.

For production use, consider adding:
- Password protection (Flask-Login)
- HTTPS (SSL/TLS certificate)
- File type restrictions
- Upload quotas
- Virus scanning

## Troubleshooting

### "Port already in use"
```bash
# Windows
netstat -ano | findstr :8965
taskkill /PID <PID> /F

# macOS/Linux
lsof -ti:8965 | xargs kill -9
```

### Files not appearing after upload
Check that the `uploads/` directory is writable:
```bash
ls -la uploads/
```

### Can't access from other devices
1. Check your firewall allows port 8965
2. Verify you're using the correct IP address
3. Ensure both devices are on the same network

## License

MIT License - Feel free to use and modify!
