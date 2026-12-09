// The app's one local page: shown while the dashboard does not answer. The
// app itself switches the window to the dashboard once it does; this page
// only reports the state and offers the guarded Start button, which the Rust
// side re-checks before it opens run_dashboard.bat.
const invoke = window.__TAURI__.core.invoke;
const message = document.getElementById('message');
const detail = document.getElementById('detail');
const start = document.getElementById('start');

const TEXT = {
  up: 'The dashboard is answering. Opening it...',
  booting: 'The dashboard is starting up...',
  starting: 'Starting the dashboard in its own console window...',
  down: 'The dashboard is not running.',
  test: 'Test mode: the dashboard on this port is not running. Start is off here, because it would launch the live run_dashboard.bat.',
};

async function refresh() {
  try {
    const info = await invoke('dashboard_state');
    message.textContent = TEXT[info.state];
    message.className = '';
    start.hidden = info.state !== 'down';
    start.disabled = false;
    detail.textContent = `Watching http://127.0.0.1:${info.port}  -  ${info.repo}\\run_dashboard.bat`;
  } catch (e) {
    message.textContent = `Could not check the dashboard: ${e}`;
    message.className = 'error';
  }
}

start.addEventListener('click', async () => {
  start.disabled = true;
  try {
    await invoke('start_dashboard');
  } catch (e) {
    message.textContent = String(e);
    message.className = 'error';
  }
  refresh();
});

// One check at a time: a check of a closed port takes about 2 s on Windows,
// so a fixed interval would stack them up.
async function poll() {
  await refresh();
  setTimeout(poll, 2000);
}
poll();
