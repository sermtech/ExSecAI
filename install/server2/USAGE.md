# File Share Server - User Guide

## 🚀 Quick Start

### First Time Setup

1. **Install Python** (if not already installed)
   - Download from: https://python.org
   - Choose Python 3.10 or higher

2. **Run the Server**
   
   **Windows:**
   ```cmd
   cd server2
   start.bat
   ```
   
   **macOS/Linux:**
   ```bash
   cd server2
   pip install -r requirements.txt
   python server.py
   ```

3. **Open Your Browser**
   - Go to: http://localhost:8965

---

## 📤 How to Upload Files

### Method 1: Drag & Drop (Easiest)
1. Open http://localhost:8965
2. Drag files directly from your computer onto the large hero upload area
3. Files upload one by one with progress shown
4. All files upload automatically!

**Multiple files**: Just drag multiple files at once - they'll queue up and upload sequentially.

### Method 2: Use the Standard Upload Form
1. Use the integrated standard upload form below the hero area
2. Select one or multiple files
3. Submit the form to add them to the library

### For Folders: Zip First

**Folders need to be zipped before uploading:**

**Windows:**
- Right-click the folder
- Select "Send to" → "Compressed (zipped) folder"
- Upload the .zip file

**macOS/Linux:**
```bash
zip -r myfolder.zip myfolder/
```
Then upload the .zip file

---

## 🔗 How to Share Files

After uploading a file:

1. **Get the Share Link**
   - Click the 🔗 (link) button next to any file in the list
   - The link is automatically copied to your clipboard!

2. **Share the Link**
   - Send it via email, chat, text, etc.
   - Anyone with the link can download the file
   - Example: `http://192.168.1.50:8965/share/a1b2c3d4`

3. **Direct Download Page**
   - When someone clicks the link, they see:
     - File name and size
     - Download button
     - Option to copy the link themselves

---

## 📥 How to Download Files

### From the File List
1. Go to http://localhost:8965
2. Find the file you want
3. Click the ⬇️ (download) button

### From a Share Link
1. Click the share link you received
2. Click the big "⬇️ Download" button
3. File downloads automatically

---

## 🌐 Network Access (Sharing with Others)

### On Your Local Network (WiFi/Ethernet)

1. **Find Your Computer's IP Address**
   
   **Windows:**
   ```cmd
   ipconfig
   ```
   Look for "IPv4 Address" (e.g., 192.168.1.50)
   
   **macOS/Linux:**
   ```bash
   ifconfig
   ```
   or
   ```bash
   ip addr
   ```

2. **Share the Network URL**
   ```
   http://YOUR_IP:8965
   ```
   Example: `http://192.168.1.50:8965`

3. **Others on Your Network** can now:
   - Access the file list
   - Upload their own files
   - Download shared files

### From the Internet (Remote Access)

#### Option A: Ngrok (Easiest - No Router Configuration)

1. **Install Ngrok**
   ```bash
   npm install -g ngrok
   ```

2. **Run Ngrok**
   ```bash
   ngrok http 8965
   ```

3. **Share the Ngrok URL**
   - Ngrok gives you a public URL like: `https://abc123xyz.ngrok.io`
   - Anyone on the internet can access it!
   - Works even behind firewalls/NAT

#### Option B: Port Forwarding (Permanent Solution)

1. **Log into Your Router**
   - Usually: http://192.168.1.1 or http://192.168.0.1
   - Check your router's label for the address

2. **Set Up Port Forwarding**
   - Forward port **8965** (TCP) to your computer's local IP
   - Example: Forward 8965 → 192.168.1.50:8965

3. **Find Your Public IP**
   - Go to: https://whatismyip.com
   - Or search "what is my ip" on Google

4. **Share the Public URL**
   ```
   http://YOUR_PUBLIC_IP:8965
   ```

⚠️ **Warning**: Port forwarding exposes your server to the internet. Use at your own risk!

---

## 📊 Features Overview

### What You Can Do

✅ **Upload Files** - Any file type, up to 500MB each  
✅ **Multiple Files** - Drag & drop multiple files at once  
✅ **Zip Support** - Upload .zip files (zip folders first)  
✅ **Drag & Drop** - Just drop files in the browser  
✅ **Get Share Links** - Unique URL for each file  
✅ **Download Files** - One-click downloads  
✅ **Delete Files** - Remove files you no longer need  
✅ **View Stats** - See total files, folders, and storage used  

### File Information Shown

- 📁 File/folder icon
- 📝 Original filename
- 📏 File size (human-readable)
- 📅 Upload date
- 🔗 Share link
- ⬇️ Download button
- 🗑️ Delete button

---

## 🔒 Security Notes

### Current Security Level: **LOW** (No Authentication)

⚠️ **Important**: This server has **NO password protection** by default.

**What this means:**
- Anyone who knows the URL can upload files
- Anyone can delete any file
- Anyone can download any file

**For safe use:**
- ✅ Use on your local network only
- ✅ Use ngrok for temporary sharing (sessions expire)
- ✅ Don't use for sensitive/private files
- ✅ Stop the server when not in use

**For production use, add:**
- Password authentication
- HTTPS (SSL certificate)
- File type restrictions
- Upload quotas per user

---

## ❓ Troubleshooting

### Server Won't Start

**"Python not found"**
- Install Python from https://python.org
- Make sure to check "Add Python to PATH" during installation

**"Port 8965 already in use"**
- Something else is using port 8965
- **Windows**: 
  ```cmd
  netstat -ano | findstr :8965
  taskkill /PID <NUMBER> /F
  ```
- **macOS/Linux**:
  ```bash
  lsof -ti:8965 | xargs kill -9
  ```
- Or edit `server.py` and change `port=8965` to another port

### Can't Access from Other Devices

1. **Check Firewall**
   - Windows Firewall might be blocking port 8965
   - Allow Python/Flask through the firewall

2. **Verify IP Address**
   - Make sure you're using the correct IP
   - IP addresses can change (reboot router = new IP)

3. **Same Network?**
   - Both devices must be on the same WiFi/network
   - Phone on cellular data won't work with local IP

### Files Not Uploading

1. **Check File Size**
   - Maximum is 500MB per file
   - Larger files will fail silently

2. **Check Console**
   - Open browser DevTools (F12)
   - Check Console tab for errors

3. **Try Different Browser**
   - Chrome, Firefox, Edge all work
   - Safari may have issues with folder uploads

### Can't Upload Folders

**Folders need to be zipped first:**

**Windows:**
- Right-click folder → Send to → Compressed (zipped) folder
- Then upload the .zip file

**macOS/Linux:**
```bash
zip -r myfolder.zip myfolder/
```
Then upload the .zip file

---

## 🎛️ Configuration

### Change Maximum File Size

Edit `server.py`, line 12:
```python
# Current: 500MB
app.config['MAX_CONTENT_LENGTH'] = 500 * 1024 * 1024

# Change to 1GB:
app.config['MAX_CONTENT_LENGTH'] = 1024 * 1024 * 1024

# Change to 100MB:
app.config['MAX_CONTENT_LENGTH'] = 100 * 1024 * 1024
```

### Change Server Port

Edit `server.py`, last line:
```python
# Current: port 8965
app.run(host='0.0.0.0', port=8965, debug=False)

# Change to port 8080:
app.run(host='0.0.0.0', port=8080, debug=False)
```

### Change Upload Directory

Edit `server.py`, lines 15-16:
```python
# Current: uploads/ in same directory
UPLOAD_BASE = Path(__file__).parent / 'uploads'

# Change to custom location:
UPLOAD_BASE = Path('/custom/path/for/uploads')
```

---

## 📁 File Structure

```
server2/
├── server.py              # Main server code
├── start.bat             # Windows quick-start script
├── requirements.txt      # Python dependencies
├── README.md            # Technical documentation
├── USAGE.md             # This file
├── uploads/             # All uploaded files stored here
│   ├── files/          # Individual files
│   ├── folders/        # Zipped folders
│   └── .metadata.json  # File database (auto-created)
├── static/
│   ├── style.css       # Website styling
│   └── app.js          # Frontend JavaScript
└── templates/
    ├── index.html      # Main page
    ├── share.html      # Share page template
    └── not_found.html  # 404 error page
```

---

## 💡 Tips & Tricks

### Quick Sharing with Ngrok

```bash
# One command to share files with anyone, anywhere:
ngrok http 8965

# Share the URL they give you (e.g., https://abc123.ngrok.io)
# Works through firewalls, no router configuration needed!
```

### Clean Up Old Files

Files are stored in `uploads/` folder. To free up space:
```bash
# Delete all uploaded files
rm -rf uploads/files/* uploads/folders/*
# Or manually delete from the web interface
```

### Monitor Storage Usage

The dashboard shows total storage used. Check `uploads/` folder size:
```bash
# Windows
wc -c uploads\*

# macOS/Linux
du -sh uploads/
```

---

## 🆘 Need Help?

Common issues and solutions:

| Problem | Solution |
|---------|----------|
| Server won't start | Install Python, check port 8965 is free |
| Can't upload files | Check file size (< 500MB), try different browser |
| Can't access from phone | Use correct IP, ensure same WiFi network |
| Links don't work | Make sure server is still running |
| Files disappear | Check `uploads/.metadata.json` not deleted |

---

## 🎉 That's It!

You're now ready to share files easily with anyone. Just:

1. Run `start.bat` (Windows) or `python server.py`
2. Open http://localhost:8965
3. Drag & drop files (or zip folders first)
4. Share the links!

Happy sharing! 🚀
