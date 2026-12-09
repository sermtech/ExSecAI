const dropZone = document.getElementById('dropZone');
const fileInput = document.getElementById('fileInput');
const nativeFileInput = document.getElementById('nativeFileInput');
const nativeUploadForm = document.getElementById('nativeUploadForm');
const fileList = document.getElementById('fileList');
const progressContainer = document.getElementById('progressContainer');
const progressBar = document.getElementById('progressBar');
const progressText = document.getElementById('progressText');
const toast = document.getElementById('toast');

let uploadQueue = [];

document.addEventListener('DOMContentLoaded', () => {
    loadFiles();
    setupDragAndDrop();
    setupClickHandlers();
});

function setupDragAndDrop() {
    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
        dropZone.addEventListener(eventName, preventDefaults, false);
        document.body.addEventListener(eventName, preventDefaults, false);
    });

    ['dragenter', 'dragover'].forEach(eventName => {
        dropZone.addEventListener(eventName, () => dropZone.classList.add('drag-over'), false);
    });

    ['dragleave', 'drop'].forEach(eventName => {
        dropZone.addEventListener(eventName, () => dropZone.classList.remove('drag-over'), false);
    });

    dropZone.addEventListener('drop', handleDrop, false);
}

function preventDefaults(e) {
    e.preventDefault();
    e.stopPropagation();
}

function handleDrop(e) {
    const files = e.dataTransfer.files;
    const items = e.dataTransfer.items;

    let hasFolder = false;
    for (let i = 0; i < items.length; i++) {
        const entry = items[i].webkitGetAsEntry?.();
        if (entry && entry.isDirectory) {
            hasFolder = true;
            break;
        }
    }

    if (hasFolder) {
        showToast('Folders aren’t supported in drag & drop right now. Zip them first.');
    }

    if (files.length > 0) {
        uploadMultipleFiles(files);
    }
}

function setupClickHandlers() {
    dropZone.addEventListener('click', () => fileInput.click());

    fileInput.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            uploadMultipleFiles(e.target.files);
        }
        fileInput.value = '';
    });
}

function uploadMultipleFiles(files) {
    uploadQueue = Array.from(files);
    showToast(`Uploading ${uploadQueue.length} file(s)…`);
    processQueue();
}

function processQueue() {
    if (uploadQueue.length === 0) {
        showProgress(100, 'Upload complete');
        setTimeout(hideProgress, 900);
        loadFiles();
        showToast('All files uploaded');
        return;
    }

    const total = uploadQueue.length;
    const file = uploadQueue.shift();
    uploadSingleFile(file, total);
}

function uploadSingleFile(file, totalRemainingAtStart) {
    const formData = new FormData();
    formData.append('file', file);
    showProgress(0, `Uploading ${file.name}`);

    fetch('/upload', {
        method: 'POST',
        body: formData,
        headers: { 'Accept': 'application/json' }
    })
        .then((response) => response.json())
        .then((data) => {
            if (!data.success) throw new Error(data.error || 'Upload failed');
            const totalUploaded = totalRemainingAtStart - uploadQueue.length;
            const total = totalUploaded + uploadQueue.length;
            const percent = Math.round((totalUploaded / total) * 100);
            showProgress(percent, `${data.filename} uploaded`);
            setTimeout(processQueue, 180);
        })
        .catch((error) => {
            console.error(error);
            showToast('Drag & drop was blocked. Use the standard upload form below the hero.');
            tryNativeFallback(file);
        });
}

function tryNativeFallback(file) {
    try {
        const dt = new DataTransfer();
        dt.items.add(file);
        nativeFileInput.files = dt.files;

        window.nativeUploadComplete = function (data) {
            if (data && data.success) {
                showToast(`${data.filename} uploaded`);
                loadFiles();
                hideProgress();
            } else {
                showToast('Use the standard upload form for this browser.');
                hideProgress();
            }
        };

        nativeUploadForm.submit();
    } catch (e) {
        console.error(e);
        showToast('Use the standard upload form for this browser.');
        hideProgress();
    }
}

function loadFiles() {
    fetch('/files')
        .then((response) => response.json())
        .then((files) => {
            renderFiles(files);
            updateStats(files);
        })
        .catch((error) => {
            console.error(error);
            fileList.innerHTML = '<div class="empty-state"><p>Couldn’t load your library.</p></div>';
        });
}

function renderFiles(files) {
    if (files.length === 0) {
        fileList.innerHTML = `
            <div class="empty-state">
                <div class="upload-orb">✦</div>
                <strong>Your library is empty.</strong>
                <p>Upload a file above to start building a beautiful delivery surface.</p>
            </div>
        `;
        return;
    }

    fileList.innerHTML = files.map((file) => `
        <article class="file-item">
            <div class="file-icon">${file.type === 'folder' ? '📦' : '✦'}</div>
            <div class="file-info">
                <div class="file-name">${escapeHtml(file.original_name)}</div>
                <div class="file-meta">${formatFileSize(file.size)} · ${formatDate(file.upload_date)} · ${file.type === 'folder' ? 'Archive' : 'File'}</div>
            </div>
            <div class="file-actions">
                <a href="/download/${file.id}" class="btn btn-primary" download>Download</a>
                <button class="btn btn-secondary" onclick="copyShareLink('${file.share_url}')">Copy link</button>
                <button class="btn btn-danger" onclick="deleteFile('${file.id}')">Delete</button>
            </div>
        </article>
    `).join('');
}

function updateStats(files) {
    document.getElementById('totalFiles').textContent = files.filter((f) => f.type === 'file').length;
    document.getElementById('totalFolders').textContent = files.filter((f) => f.type === 'folder').length;
    document.getElementById('totalSize').textContent = formatFileSize(files.reduce((sum, f) => sum + (f.size || 0), 0));
}

function showProgress(percent, text) {
    progressContainer.style.display = 'block';
    progressBar.style.width = `${percent}%`;
    progressText.textContent = text;
}

function hideProgress() {
    progressContainer.style.display = 'none';
    progressBar.style.width = '0%';
}

function showToast(message) {
    toast.textContent = message;
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 2600);
}

function copyShareLink(url) {
    navigator.clipboard.writeText(url)
        .then(() => showToast('Link copied'))
        .catch(() => {
            const textarea = document.createElement('textarea');
            textarea.value = url;
            document.body.appendChild(textarea);
            textarea.select();
            document.execCommand('copy');
            document.body.removeChild(textarea);
            showToast('Link copied');
        });
}

function deleteFile(fileId) {
    if (!confirm('Delete this file from your library?')) return;
    fetch(`/delete/${fileId}`, { method: 'POST' })
        .then((response) => response.json())
        .then((data) => {
            if (!data.success) throw new Error(data.error || 'Delete failed');
            showToast('File deleted');
            loadFiles();
        })
        .catch((error) => showToast(error.message));
}

function formatFileSize(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${Math.round((bytes / Math.pow(k, i)) * 100) / 100} ${sizes[i]}`;
}

function formatDate(isoString) {
    try {
        return new Date(isoString).toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit'
        });
    } catch {
        return isoString;
    }
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

setInterval(loadFiles, 30000);
