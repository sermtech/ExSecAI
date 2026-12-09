"""
File Sharing Web Server
A self-contained Python web server for sharing files and folders via drag-and-drop.
"""

import os
import uuid
import json
import shutil
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path
from flask import Flask, request, jsonify, send_file, render_template, redirect, url_for, abort
from werkzeug.utils import secure_filename
from flask_cors import CORS

app = Flask(__name__)
app.config['MAX_CONTENT_LENGTH'] = 500 * 1024 * 1024  # 500MB max file size

# Enable CORS for all routes
CORS(app, resources={r"/upload": {"origins": "*"}, r"/upload-folder": {"origins": "*"}})

# Add security headers
@app.after_request
def add_security_headers(response):
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['X-Frame-Options'] = 'DENY'
    response.headers['X-XSS-Protection'] = '1; mode=block'
    # Allow localhost and file:// for development
    response.headers['Access-Control-Allow-Origin'] = '*'
    response.headers['Access-Control-Allow-Methods'] = 'GET, POST, DELETE, OPTIONS'
    response.headers['Access-Control-Allow-Headers'] = 'Content-Type'
    return response

# Custom Jinja2 filter for human-readable file sizes
@app.template_filter('human_readable_size')
def human_readable_size(size_bytes):
    for unit in ['B', 'KB', 'MB', 'GB', 'TB']:
        if size_bytes < 1024.0:
            return f"{size_bytes:.2f} {unit}"
        size_bytes /= 1024.0
    return f"{size_bytes:.2f} PB"

# Configuration
UPLOAD_BASE = Path(__file__).parent / 'uploads'
FILES_DIR = UPLOAD_BASE / 'files'
FOLDERS_DIR = UPLOAD_BASE / 'folders'
METADATA_FILE = Path(__file__).parent / 'uploads' / '.metadata.json'

# Ensure directories exist
for directory in [FILES_DIR, FOLDERS_DIR]:
    directory.mkdir(parents=True, exist_ok=True)

def load_metadata():
    """Load file metadata from JSON."""
    if METADATA_FILE.exists():
        with open(METADATA_FILE, 'r') as f:
            return json.load(f)
    return {}

def save_metadata(metadata):
    """Save file metadata to JSON."""
    with open(METADATA_FILE, 'w') as f:
        json.dump(metadata, f, indent=2, default=str)

def generate_share_id():
    """Generate unique share ID."""
    return str(uuid.uuid4())[:8]

@app.route('/')
def index():
    """Main page with drag-and-drop interface."""
    return render_template('index.html', uploaded=request.args.get('uploaded'), error=request.args.get('error'))

@app.route('/test')
def test_upload():
    abort(404)

def _save_uploaded_file(file):
    """Save uploaded file and return metadata payload."""
    original_filename = secure_filename(file.filename)
    file_id = generate_share_id()
    timestamp = datetime.now().isoformat()

    filepath = FILES_DIR / f"{file_id}_{original_filename}"
    file.save(str(filepath))

    file_size = os.path.getsize(filepath)
    file_type = original_filename.split('.')[-1].lower() if '.' in original_filename else 'unknown'

    metadata = load_metadata()
    metadata[file_id] = {
        'id': file_id,
        'original_name': original_filename,
        'stored_path': str(filepath),
        'type': 'file',
        'file_type': file_type,
        'size': file_size,
        'upload_date': timestamp,
        'share_url': f"{request.host_url}share/{file_id}"
    }
    save_metadata(metadata)

    return {
        'success': True,
        'file_id': file_id,
        'filename': original_filename,
        'size': file_size,
        'share_url': metadata[file_id]['share_url']
    }


def _save_uploaded_folder(files):
    """Save uploaded folder files as a zip preserving relative paths."""
    file_id = generate_share_id()
    timestamp = datetime.now().isoformat()

    valid_files = [f for f in files if f and f.filename]
    if not valid_files:
        raise ValueError('No folder files provided')

    first_name = valid_files[0].filename.replace('\\', '/')
    root_folder = first_name.split('/')[0] if '/' in first_name else Path(first_name).stem or 'folder'
    zip_display_name = f"{root_folder}.zip"
    zip_path = FOLDERS_DIR / f"{file_id}_{secure_filename(root_folder)}.zip"

    with tempfile.TemporaryDirectory() as tmpdir:
        temp_root = Path(tmpdir) / root_folder
        temp_root.mkdir(parents=True, exist_ok=True)

        for file in valid_files:
            rel_path = file.filename.replace('\\', '/')
            target = Path(tmpdir) / rel_path
            target.parent.mkdir(parents=True, exist_ok=True)
            file.save(str(target))

        with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zf:
            for path in temp_root.rglob('*'):
                if path.is_file():
                    zf.write(path, arcname=str(path.relative_to(Path(tmpdir))).replace('\\', '/'))

    file_size = os.path.getsize(zip_path)
    metadata = load_metadata()
    metadata[file_id] = {
        'id': file_id,
        'original_name': zip_display_name,
        'stored_path': str(zip_path),
        'type': 'folder',
        'file_type': 'zip',
        'size': file_size,
        'upload_date': timestamp,
        'share_url': f"{request.host_url}share/{file_id}"
    }
    save_metadata(metadata)

    return {
        'success': True,
        'file_id': file_id,
        'filename': zip_display_name,
        'size': file_size,
        'share_url': metadata[file_id]['share_url']
    }


@app.route('/upload', methods=['POST'])
def upload_file():
    """Handle single file upload."""
    import sys
    print(f"[UPLOAD] Received file upload request", flush=True)
    sys.stdout.flush()
    try:
        if 'file' not in request.files:
            print(f"[UPLOAD ERROR] No file provided", flush=True)
            return jsonify({'error': 'No file provided'}), 400

        file = request.files['file']
        if file.filename == '':
            print(f"[UPLOAD ERROR] No file selected", flush=True)
            return jsonify({'error': 'No file selected'}), 400

        print(f"[UPLOAD] Processing file: {file.filename}", flush=True)
        payload = _save_uploaded_file(file)
        print(f"[UPLOAD SUCCESS] File saved: {payload['filename']} ({payload['size']} bytes)", flush=True)
        return jsonify(payload), 201

    except Exception as e:
        print(f"[UPLOAD EXCEPTION] {str(e)}", flush=True)
        import traceback
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500


@app.route('/upload-native', methods=['POST'])
def upload_native():
    """Handle native form upload for browsers/extensions blocking fetch/XHR."""
    try:
        if 'file' not in request.files:
            body = "<script>window.parent.nativeUploadComplete({success:false,error:'No file provided'});</script>"
            return body, 400, {'Content-Type': 'text/html; charset=utf-8'}

        file = request.files['file']
        if file.filename == '':
            body = "<script>window.parent.nativeUploadComplete({success:false,error:'No file selected'});</script>"
            return body, 400, {'Content-Type': 'text/html; charset=utf-8'}

        print(f"[NATIVE UPLOAD] Processing file: {file.filename}", flush=True)
        payload = _save_uploaded_file(file)
        print(f"[NATIVE UPLOAD SUCCESS] File saved: {payload['filename']} ({payload['size']} bytes)", flush=True)

        script = (
            "<script>window.parent.nativeUploadComplete(" + json.dumps(payload) + ");</script>"
        )
        return script, 201, {'Content-Type': 'text/html; charset=utf-8'}
    except Exception as e:
        print(f"[NATIVE UPLOAD EXCEPTION] {str(e)}", flush=True)
        script = (
            "<script>window.parent.nativeUploadComplete(" + json.dumps({'success': False, 'error': str(e)}) + ");</script>"
        )
        return script, 500, {'Content-Type': 'text/html; charset=utf-8'}


@app.route('/upload-native-page', methods=['POST'])
def upload_native_page():
    """Handle normal browser form uploads with full-page redirect."""
    try:
        files = request.files.getlist('file')
        uploaded = 0
        for file in files:
            if file and file.filename:
                print(f"[PAGE UPLOAD] Processing file: {file.filename}", flush=True)
                payload = _save_uploaded_file(file)
                print(f"[PAGE UPLOAD SUCCESS] File saved: {payload['filename']} ({payload['size']} bytes)", flush=True)
                uploaded += 1
        return redirect(url_for('index', uploaded=uploaded))
    except Exception as e:
        print(f"[PAGE UPLOAD EXCEPTION] {str(e)}", flush=True)
        return redirect(url_for('index', error=str(e)))


@app.route('/upload-folder-native-page', methods=['POST'])
def upload_folder_native_page():
    """Handle plain browser folder uploads, zipping folder contents server-side."""
    try:
        files = request.files.getlist('folder_files')
        print(f"[PAGE FOLDER UPLOAD] Received {len(files)} file(s)", flush=True)
        payload = _save_uploaded_folder(files)
        print(f"[PAGE FOLDER UPLOAD SUCCESS] Saved zip: {payload['filename']} ({payload['size']} bytes)", flush=True)
        return redirect(url_for('index', uploaded=1, folder=1))
    except Exception as e:
        print(f"[PAGE FOLDER UPLOAD EXCEPTION] {str(e)}", flush=True)
        return redirect(url_for('index', error=str(e), folder=1))

@app.route('/upload-folder', methods=['POST'])
def upload_folder():
    """Handle folder upload (zips and stores)."""
    try:
        if 'folder' not in request.files:
            return jsonify({'error': 'No folder provided'}), 400
        
        # Get folder path from form data
        folder_path = request.form.get('folder_path', '')
        if not folder_path:
            return jsonify({'error': 'No folder path provided'}), 400
        
        # Convert to Path object and secure it
        folder_path = Path(folder_path)
        if not folder_path.is_absolute():
            folder_path = Path.cwd() / folder_path
        
        folder_name = folder_path.name
        file_id = generate_share_id()
        timestamp = datetime.now().isoformat()
        
        # Create zip file
        zip_filename = f"{file_id}_{folder_name}.zip"
        zip_path = FOLDERS_DIR / zip_filename
        
        # Zip the folder
        shutil.make_archive(str(FOLDERS_DIR / f"{file_id}_{folder_name}"), 'zip', folder_path)
        
        # Get file info
        file_size = os.path.getsize(zip_path)
        
        # Save metadata
        metadata = load_metadata()
        metadata[file_id] = {
            'id': file_id,
            'original_name': folder_name,
            'stored_path': str(zip_path),
            'type': 'folder',
            'file_type': 'zip',
            'size': file_size,
            'upload_date': timestamp,
            'share_url': f"{request.host_url}share/{file_id}"
        }
        save_metadata(metadata)
        
        return jsonify({
            'success': True,
            'file_id': file_id,
            'filename': folder_name,
            'size': file_size,
            'share_url': metadata[file_id]['share_url']
        }), 201
        
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/files', methods=['GET'])
def list_files():
    """List all uploaded files."""
    metadata = load_metadata()
    files_list = list(metadata.values())
    
    # Sort by upload date (newest first)
    files_list.sort(key=lambda x: x.get('upload_date', ''), reverse=True)
    
    return jsonify(files_list)

@app.route('/download/<file_id>')
def download_file(file_id):
    """Download a file by ID."""
    try:
        metadata = load_metadata()
        if file_id not in metadata:
            return jsonify({'error': 'File not found'}), 404
        
        file_info = metadata[file_id]
        filepath = Path(file_info['stored_path'])
        
        if not filepath.exists():
            return jsonify({'error': 'File not found on disk'}), 404
        
        return send_file(
            filepath,
            as_attachment=True,
            download_name=file_info['original_name']
        )
        
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/share/<file_id>')
def share_file(file_id):
    """Public share page for a file."""
    metadata = load_metadata()
    if file_id not in metadata:
        return render_template('not_found.html', message='File not found'), 200

    file_info = metadata[file_id]
    return render_template('share.html', file_info=file_info)


@app.errorhandler(404)
def handle_not_found(error):
    return render_template('not_found.html', message='That page is unavailable.'), 404

@app.route('/delete/<file_id>', methods=['POST'])
def delete_file(file_id):
    """Delete a file by ID."""
    try:
        metadata = load_metadata()
        if file_id not in metadata:
            return jsonify({'error': 'File not found'}), 404
        
        file_info = metadata[file_id]
        filepath = Path(file_info['stored_path'])
        
        # Delete file from disk
        if filepath.exists():
            filepath.unlink()
        
        # Remove from metadata
        del metadata[file_id]
        save_metadata(metadata)
        
        return jsonify({'success': True, 'message': 'File deleted'})
        
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/stats')
def get_stats():
    """Get storage statistics."""
    metadata = load_metadata()
    
    total_files = len([f for f in metadata.values() if f['type'] == 'file'])
    total_folders = len([f for f in metadata.values() if f['type'] == 'folder'])
    total_size = sum(f.get('size', 0) for f in metadata.values())
    
    return jsonify({
        'total_files': total_files,
        'total_folders': total_folders,
        'total_size': total_size,
        'total_size_human': format_file_size(total_size)
    })

def format_file_size(size_bytes):
    """Format file size in human-readable format."""
    for unit in ['B', 'KB', 'MB', 'GB', 'TB']:
        if size_bytes < 1024.0:
            return f"{size_bytes:.2f} {unit}"
        size_bytes /= 1024.0
    return f"{size_bytes:.2f} PB"

if __name__ == '__main__':
    print("=" * 60)
    print("File Sharing Server")
    print("=" * 60)
    print(f"Local access: http://localhost:8965")
    print(f"Network access: http://0.0.0.0:8965")
    print(f"Uploads stored in: {UPLOAD_BASE}")
    print("=" * 60)
    print("Press Ctrl+C to stop the server")
    print("=" * 60)
    
    app.run(host='0.0.0.0', port=8965, debug=False, use_reloader=False)
