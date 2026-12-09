#!/usr/bin/env node
/**
 * agent-browser-win.mjs - Windows wrapper for agent-browser
 *
 * Bypasses the broken Rust binary (UNC path bug + Hyper-V port conflicts)
 * by starting the Node.js daemon directly and forwarding CLI commands via TCP.
 *
 * Usage: node agent-browser-win.mjs [global-opts] <command> [args...]
 * Or:    agent-browser-win [global-opts] <command> [args...]
 */

import * as net from 'node:net';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { execSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const APP_DIR = path.join(os.homedir(), '.agent-browser');
const SESSION_MAP_FILE = path.join(APP_DIR, 'session-map.json');
const DAEMON_STARTUP_TIMEOUT_MS = 15000;
const COMMAND_TIMEOUT_MS = 120000;

// ---------------------------------------------------------------------------
// Port computation (mirrors daemon.js:116-124)
// ---------------------------------------------------------------------------

function getPortForSession(session) {
  let hash = 0;
  for (let i = 0; i < session.length; i++) {
    hash = (hash << 5) - hash + session.charCodeAt(i);
    hash |= 0;
  }
  return 49152 + (Math.abs(hash) % 16383);
}

// ---------------------------------------------------------------------------
// Windows excluded port range detection
// ---------------------------------------------------------------------------

let _excludedRangesCache = null;

function getExcludedPortRanges() {
  if (_excludedRangesCache) return _excludedRangesCache;
  try {
    const output = execSync('netsh interface ipv4 show excludedportrange protocol=tcp', {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    });
    const ranges = [];
    for (const line of output.split('\n')) {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s*/);
      if (m) {
        ranges.push({ start: parseInt(m[1], 10), end: parseInt(m[2], 10) });
      }
    }
    _excludedRangesCache = ranges;
    return ranges;
  } catch {
    _excludedRangesCache = [];
    return [];
  }
}

function isPortExcluded(port) {
  const ranges = getExcludedPortRanges();
  return ranges.some(r => port >= r.start && port <= r.end);
}

// ---------------------------------------------------------------------------
// Session mapping (safe port resolution)
// ---------------------------------------------------------------------------

function readSessionMap() {
  try {
    return JSON.parse(fs.readFileSync(SESSION_MAP_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeSessionMap(map) {
  fs.mkdirSync(APP_DIR, { recursive: true });
  const tmp = SESSION_MAP_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2));
  fs.renameSync(tmp, SESSION_MAP_FILE);
}

function findSafeSession(requested) {
  const port = getPortForSession(requested);
  if (!isPortExcluded(port)) return requested;

  // Try suffixed variants
  for (let i = 1; i < 200; i++) {
    const candidate = `${requested}-${i}`;
    const candidatePort = getPortForSession(candidate);
    if (!isPortExcluded(candidatePort)) {
      return candidate;
    }
  }
  // Give up, return original and let it fail with a clear error
  return requested;
}

function resolveSession(requested) {
  const map = readSessionMap();

  // If we have a mapping and the daemon is still alive, reuse it
  if (map[requested]) {
    const mapped = map[requested];
    if (isDaemonRunning(mapped)) return mapped;
    // Stale mapping, remove it
    delete map[requested];
    writeSessionMap(map);
  }

  const safe = findSafeSession(requested);
  if (safe !== requested) {
    map[requested] = safe;
    writeSessionMap(map);
    process.stderr.write(
      `[agent-browser-win] Port for "${requested}" is excluded by Hyper-V. Using "${safe}" (port ${getPortForSession(safe)}) instead.\n`
    );
  }
  return safe;
}

// ---------------------------------------------------------------------------
// Daemon lifecycle
// ---------------------------------------------------------------------------

function isDaemonRunning(session) {
  const pidFile = path.join(APP_DIR, `${session}.pid`);
  if (!fs.existsSync(pidFile)) return false;
  try {
    const pid = parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
    process.kill(pid, 0);
    return true;
  } catch {
    // Stale PID file, clean up
    cleanupSession(session);
    return false;
  }
}

function cleanupSession(session) {
  for (const ext of ['.pid', '.port', '.sock', '.stream']) {
    const f = path.join(APP_DIR, `${session}${ext}`);
    try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch { /* ignore */ }
  }
}

function findAgentBrowserHome() {
  if (process.env.AGENT_BROWSER_HOME) return process.env.AGENT_BROWSER_HOME;

  const candidates = [
    path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', 'agent-browser'),
    path.join(os.homedir(), 'AppData', 'Local', 'npm', 'node_modules', 'agent-browser'),
  ];

  // Also try npm prefix
  try {
    const prefix = execSync('npm prefix -g', { encoding: 'utf8', timeout: 5000, windowsHide: true }).trim();
    candidates.push(path.join(prefix, 'node_modules', 'agent-browser'));
  } catch { /* ignore */ }

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'dist', 'daemon.js'))) return dir;
  }

  throw new Error(
    'Cannot find agent-browser installation. Set AGENT_BROWSER_HOME to the agent-browser package directory.'
  );
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function ensureDaemon(session, globalOpts) {
  if (isDaemonRunning(session)) {
    return readPort(session);
  }

  const abHome = findAgentBrowserHome();
  const daemonPath = path.join(abHome, 'dist', 'daemon.js');

  fs.mkdirSync(APP_DIR, { recursive: true });
  cleanupSession(session);

  const env = { ...process.env };
  env.AGENT_BROWSER_SESSION = session;
  env.AGENT_BROWSER_DAEMON = '1';
  if (globalOpts.headed) env.AGENT_BROWSER_HEADED = '1';
  if (globalOpts.proxy) env.AGENT_BROWSER_PROXY = globalOpts.proxy;
  if (globalOpts.executablePath) env.AGENT_BROWSER_EXECUTABLE_PATH = globalOpts.executablePath;
  if (globalOpts.ignoreHttpsErrors) env.AGENT_BROWSER_IGNORE_HTTPS_ERRORS = '1';

  const child = spawn(process.execPath, [daemonPath], {
    env,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();

  // Poll for .port file
  const portFile = path.join(APP_DIR, `${session}.port`);
  const deadline = Date.now() + DAEMON_STARTUP_TIMEOUT_MS;

  while (Date.now() < deadline) {
    if (fs.existsSync(portFile)) {
      const port = parseInt(fs.readFileSync(portFile, 'utf8').trim(), 10);
      if (port > 0) {
        // Verify we can actually connect
        try {
          await testConnection(port);
          return port;
        } catch {
          // Port file exists but daemon not ready yet
        }
      }
    }
    await sleep(200);
  }

  throw new Error(
    `Daemon failed to start within ${DAEMON_STARTUP_TIMEOUT_MS / 1000}s for session "${session}". ` +
    `Check if port ${getPortForSession(session)} is available.`
  );
}

function readPort(session) {
  const portFile = path.join(APP_DIR, `${session}.port`);
  if (fs.existsSync(portFile)) {
    const port = parseInt(fs.readFileSync(portFile, 'utf8').trim(), 10);
    if (port > 0) return port;
  }
  return getPortForSession(session);
}

function testConnection(port) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
      sock.destroy();
      resolve();
    });
    sock.on('error', reject);
    sock.setTimeout(2000, () => { sock.destroy(); reject(new Error('timeout')); });
  });
}

// ---------------------------------------------------------------------------
// TCP command sender
// ---------------------------------------------------------------------------

function sendCommand(port, commandJson) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    let buffer = '';
    let resolved = false;

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        sock.destroy();
        reject(new Error(`Command timed out after ${COMMAND_TIMEOUT_MS / 1000}s`));
      }
    }, COMMAND_TIMEOUT_MS);

    sock.on('connect', () => {
      sock.write(JSON.stringify(commandJson) + '\n');
    });

    sock.on('data', (data) => {
      buffer += data.toString();
      const idx = buffer.indexOf('\n');
      if (idx !== -1) {
        clearTimeout(timer);
        resolved = true;
        const line = buffer.substring(0, idx);
        sock.destroy();
        try {
          resolve(JSON.parse(line));
        } catch {
          resolve({ success: false, error: 'Invalid response from daemon' });
        }
      }
    });

    sock.on('error', (err) => {
      if (!resolved) {
        clearTimeout(timer);
        resolved = true;
        reject(err);
      }
    });

    sock.on('close', () => {
      if (!resolved) {
        clearTimeout(timer);
        resolved = true;
        if (buffer.trim()) {
          try { resolve(JSON.parse(buffer.trim())); } catch { reject(new Error('Connection closed')); }
        } else {
          reject(new Error('Connection closed without response'));
        }
      }
    });
  });
}

// ---------------------------------------------------------------------------
// CLI argument parser
// ---------------------------------------------------------------------------

function parseCliArgs(argv) {
  const globalOpts = {
    session: process.env.AGENT_BROWSER_SESSION || 'default',
    headed: process.env.AGENT_BROWSER_HEADED === '1',
    json: false,
    full: false,
    proxy: process.env.AGENT_BROWSER_PROXY || null,
    executablePath: process.env.AGENT_BROWSER_EXECUTABLE_PATH || null,
    ignoreHttpsErrors: process.env.AGENT_BROWSER_IGNORE_HTTPS_ERRORS === '1',
  };

  const args = [...argv];
  const rest = [];

  // Extract global options
  while (args.length > 0) {
    const a = args[0];
    if (a === '--session' && args.length > 1) { args.shift(); globalOpts.session = args.shift(); continue; }
    if (a === '--headed') { args.shift(); globalOpts.headed = true; continue; }
    if (a === '--json') { args.shift(); globalOpts.json = true; continue; }
    if (a === '--full' || a === '-f') { args.shift(); globalOpts.full = true; continue; }
    if (a === '--proxy' && args.length > 1) { args.shift(); globalOpts.proxy = args.shift(); continue; }
    if (a === '--ignore-https-errors') { args.shift(); globalOpts.ignoreHttpsErrors = true; continue; }
    if (a === '--executable-path' && args.length > 1) { args.shift(); globalOpts.executablePath = args.shift(); continue; }
    if (a === '--raw' && args.length > 1) {
      args.shift();
      const rawJson = args.shift();
      // Consume remaining as part of raw
      return { globalOpts, command: JSON.parse(rawJson), rawMode: true };
    }
    rest.push(args.shift());
  }

  if (rest.length === 0) {
    printUsage();
    process.exit(1);
  }

  const command = buildCommand(rest, globalOpts);
  return { globalOpts, command, rawMode: false };
}

function buildCommand(args, globalOpts) {
  const id = randomUUID().slice(0, 8);
  const action = args[0].toLowerCase();

  // Simple no-arg commands
  const noArgActions = {
    'close': 'close', 'quit': 'close', 'exit': 'close',
    'back': 'back', 'forward': 'forward', 'reload': 'reload',
    'title': 'title', 'url': 'url',
    'mainframe': 'mainframe',
    'bringtofront': 'bringtofront',
    'pause': 'pause',
  };
  if (noArgActions[action]) {
    return { id, action: noArgActions[action] };
  }

  switch (action) {
    // Navigation
    case 'open': case 'goto': case 'navigate': {
      const url = args[1] || '';
      return { id, action: 'navigate', url };
    }

    case 'connect': {
      return { id, action: 'launch', cdpPort: parseInt(args[1], 10) };
    }

    // Snapshot
    case 'snapshot': {
      const cmd = { id, action: 'snapshot' };
      for (let i = 1; i < args.length; i++) {
        if (args[i] === '-i') cmd.interactive = true;
        else if (args[i] === '-c') cmd.compact = true;
        else if (args[i] === '-d' && args[i + 1]) { cmd.maxDepth = parseInt(args[++i], 10); }
        else if (args[i] === '-s' && args[i + 1]) { cmd.selector = args[++i]; }
        else if (args[i] === '--cursor') cmd.cursor = true;
      }
      return cmd;
    }

    // Interactions with selector
    case 'click': return { id, action: 'click', selector: args[1] };
    case 'dblclick': return { id, action: 'dblclick', selector: args[1] };
    case 'focus': return { id, action: 'focus', selector: args[1] };
    case 'hover': return { id, action: 'hover', selector: args[1] };
    case 'check': return { id, action: 'check', selector: args[1] };
    case 'uncheck': return { id, action: 'uncheck', selector: args[1] };
    case 'highlight': return { id, action: 'highlight', selector: args[1] };
    case 'clear': return { id, action: 'clear', selector: args[1] };
    case 'selectall': return { id, action: 'selectall', selector: args[1] };
    case 'scrollintoview': case 'scrollinto': return { id, action: 'scrollintoview', selector: args[1] };
    case 'tap': return { id, action: 'tap', selector: args[1] };

    case 'fill': return { id, action: 'fill', selector: args[1], value: args[2] || '' };
    case 'type': {
      const cmd = { id, action: 'type', selector: args[1], text: args[2] || '' };
      if (args.includes('--clear')) cmd.clear = true;
      return cmd;
    }

    case 'press': case 'key': return { id, action: 'press', key: args[1], ...(args[2] ? { selector: args[2] } : {}) };
    case 'keydown': return { id, action: 'keydown', key: args[1] };
    case 'keyup': return { id, action: 'keyup', key: args[1] };
    case 'keyboard': return { id, action: 'keyboard', keys: args[1] };

    case 'select': {
      const values = args.slice(2);
      return { id, action: 'select', selector: args[1], values: values.length === 1 ? values[0] : values };
    }

    case 'drag': return { id, action: 'drag', source: args[1], target: args[2] };
    case 'upload': return { id, action: 'upload', selector: args[1], files: args.slice(2) };

    // Screenshot
    case 'screenshot': {
      const cmd = { id, action: 'screenshot' };
      if (globalOpts.full) cmd.fullPage = true;
      for (let i = 1; i < args.length; i++) {
        if (args[i] === '--full' || args[i] === '-f') cmd.fullPage = true;
        else if (args[i] === '--selector' && args[i + 1]) cmd.selector = args[++i];
        else if (args[i] === '--format' && args[i + 1]) cmd.format = args[++i];
        else if (!args[i].startsWith('-')) cmd.path = args[i];
      }
      return cmd;
    }

    case 'pdf': return { id, action: 'pdf', path: args[1] };

    // Get information
    case 'get': {
      const sub = (args[1] || '').toLowerCase();
      switch (sub) {
        case 'text': return { id, action: 'gettext', selector: args[2] };
        case 'html': return { id, action: 'innerhtml', selector: args[2] };
        case 'value': return { id, action: 'inputvalue', selector: args[2] };
        case 'attr': return { id, action: 'getattribute', selector: args[2], attribute: args[3] };
        case 'title': return { id, action: 'title' };
        case 'url': return { id, action: 'url' };
        case 'count': return { id, action: 'count', selector: args[2] };
        case 'box': return { id, action: 'boundingbox', selector: args[2] };
        case 'styles': return { id, action: 'styles', selector: args[2] };
        default:
          throw new Error(`Unknown get subcommand: ${sub}. Use: text, html, value, attr, title, url, count, box, styles`);
      }
    }

    // State checks
    case 'is': {
      const sub = (args[1] || '').toLowerCase();
      switch (sub) {
        case 'visible': return { id, action: 'isvisible', selector: args[2] };
        case 'enabled': return { id, action: 'isenabled', selector: args[2] };
        case 'checked': return { id, action: 'ischecked', selector: args[2] };
        default:
          throw new Error(`Unknown is subcommand: ${sub}. Use: visible, enabled, checked`);
      }
    }

    // Scroll
    case 'scroll': {
      const cmd = { id, action: 'scroll' };
      if (args[1]) {
        const dir = args[1].toLowerCase();
        if (['up', 'down', 'left', 'right'].includes(dir)) {
          cmd.direction = dir;
          if (args[2]) cmd.amount = parseInt(args[2], 10);
        } else {
          cmd.selector = args[1];
          if (args[2]) {
            cmd.direction = args[2].toLowerCase();
            if (args[3]) cmd.amount = parseInt(args[3], 10);
          }
        }
      }
      return cmd;
    }

    // Eval
    case 'eval': case 'evaluate': return { id, action: 'evaluate', script: args[1] };

    // Wait
    case 'wait': {
      if (!args[1]) return { id, action: 'wait', timeout: 1000 };
      const sub = args[1].toLowerCase();
      if (sub === 'for' && args[2]) {
        const target = args[2].toLowerCase();
        if (target === 'url') return { id, action: 'waitforurl', url: args[3], ...(args[4] ? { timeout: parseInt(args[4], 10) } : {}) };
        if (target === 'load' || target === 'networkidle' || target === 'domcontentloaded')
          return { id, action: 'waitforloadstate', state: target === 'load' ? 'load' : target };
        if (target === 'function') return { id, action: 'waitforfunction', expression: args[3] };
        if (target === 'download') return { id, action: 'waitfordownload', ...(args[3] ? { path: args[3] } : {}) };
        // wait for <selector>
        return { id, action: 'wait', selector: args[2], ...(args[3] ? { state: args[3] } : {}) };
      }
      // wait <ms>
      const ms = parseInt(sub, 10);
      if (!isNaN(ms)) return { id, action: 'wait', timeout: ms };
      // wait <selector>
      return { id, action: 'wait', selector: args[1] };
    }

    // State management
    case 'state': {
      const sub = (args[1] || '').toLowerCase();
      switch (sub) {
        case 'save': return { id, action: 'state_save', path: args[2] };
        case 'load': return { id, action: 'state_load', path: args[2] };
        case 'list': return { id, action: 'state_list' };
        case 'clear': return { id, action: 'state_clear', ...(args[2] ? { sessionName: args[2] } : {}), ...(args.includes('--all') ? { all: true } : {}) };
        case 'show': return { id, action: 'state_show', filename: args[2] };
        case 'clean': return { id, action: 'state_clean', days: parseInt(args[2], 10) };
        case 'rename': return { id, action: 'state_rename', oldName: args[2], newName: args[3] };
        default:
          throw new Error(`Unknown state subcommand: ${sub}. Use: save, load, list, clear, show, clean, rename`);
      }
    }

    // Recording
    case 'record': {
      const sub = (args[1] || '').toLowerCase();
      switch (sub) {
        case 'start': return { id, action: 'recording_start', path: args[2], ...(args[3] ? { url: args[3] } : {}) };
        case 'stop': return { id, action: 'recording_stop' };
        case 'restart': return { id, action: 'recording_restart', path: args[2], ...(args[3] ? { url: args[3] } : {}) };
        default:
          throw new Error(`Unknown record subcommand: ${sub}. Use: start, stop, restart`);
      }
    }

    // Trace
    case 'trace': {
      const sub = (args[1] || '').toLowerCase();
      if (sub === 'start') return { id, action: 'trace_start' };
      if (sub === 'stop') return { id, action: 'trace_stop', path: args[2] };
      throw new Error(`Unknown trace subcommand: ${sub}. Use: start, stop`);
    }

    // HAR
    case 'har': {
      const sub = (args[1] || '').toLowerCase();
      if (sub === 'start') return { id, action: 'har_start' };
      if (sub === 'stop') return { id, action: 'har_stop', path: args[2] };
      throw new Error(`Unknown har subcommand: ${sub}. Use: start, stop`);
    }

    // Cookies
    case 'cookies': {
      const sub = (args[1] || '').toLowerCase();
      if (sub === 'get') return { id, action: 'cookies_get' };
      if (sub === 'clear') return { id, action: 'cookies_clear' };
      if (sub === 'set') {
        try {
          return { id, action: 'cookies_set', cookies: JSON.parse(args[2]) };
        } catch {
          throw new Error('cookies set requires valid JSON array of cookie objects');
        }
      }
      throw new Error(`Unknown cookies subcommand: ${sub}. Use: get, set, clear`);
    }

    // Storage
    case 'storage': {
      const storageType = (args[1] || 'local').toLowerCase();
      const sub = (args[2] || 'get').toLowerCase();
      const type = storageType === 'session' ? 'session' : 'local';
      if (sub === 'get') return { id, action: 'storage_get', type, ...(args[3] ? { key: args[3] } : {}) };
      if (sub === 'set') return { id, action: 'storage_set', type, key: args[3], value: args[4] };
      if (sub === 'clear') return { id, action: 'storage_clear', type };
      throw new Error(`Unknown storage subcommand: ${sub}. Use: get, set, clear`);
    }

    // Tabs
    case 'tab': {
      const sub = (args[1] || 'list').toLowerCase();
      if (sub === 'list') return { id, action: 'tab_list' };
      if (sub === 'new') return { id, action: 'tab_new', ...(args[2] ? { url: args[2] } : {}) };
      if (sub === 'close') return { id, action: 'tab_close', ...(args[2] ? { index: parseInt(args[2], 10) } : {}) };
      if (sub === 'switch') return { id, action: 'tab_switch', index: parseInt(args[2], 10) };
      // tab <number> = switch
      const n = parseInt(sub, 10);
      if (!isNaN(n)) return { id, action: 'tab_switch', index: n };
      throw new Error(`Unknown tab subcommand: ${sub}. Use: list, new, close, switch, <number>`);
    }

    case 'window': {
      if ((args[1] || '').toLowerCase() === 'new') return { id, action: 'window_new' };
      throw new Error('Unknown window subcommand. Use: new');
    }

    // Frames
    case 'frame': {
      if (!args[1] || args[1].toLowerCase() === 'main') return { id, action: 'mainframe' };
      return { id, action: 'frame', selector: args[1] };
    }

    // Dialog
    case 'dialog': {
      const sub = (args[1] || '').toLowerCase();
      return { id, action: 'dialog', response: sub === 'dismiss' ? 'dismiss' : 'accept', ...(args[2] ? { promptText: args[2] } : {}) };
    }

    // Set commands
    case 'set': {
      const sub = (args[1] || '').toLowerCase();
      switch (sub) {
        case 'viewport': return { id, action: 'viewport', width: parseInt(args[2], 10), height: parseInt(args[3], 10) };
        case 'device': return { id, action: 'device', device: args[2] };
        case 'geo': case 'geolocation': return { id, action: 'geolocation', latitude: parseFloat(args[2]), longitude: parseFloat(args[3]) };
        case 'offline': return { id, action: 'offline', offline: args[2] !== 'off' && args[2] !== 'false' };
        case 'headers': return { id, action: 'headers', headers: JSON.parse(args[2]) };
        case 'credentials': return { id, action: 'credentials', username: args[2], password: args[3] };
        case 'media': {
          const scheme = args[2] || 'dark';
          return { id, action: 'emulatemedia', colorScheme: scheme };
        }
        case 'timezone': return { id, action: 'timezone', timezone: args[2] };
        case 'locale': return { id, action: 'locale', locale: args[2] };
        case 'useragent': return { id, action: 'useragent', userAgent: args[2] };
        default:
          throw new Error(`Unknown set subcommand: ${sub}`);
      }
    }

    // Console/errors
    case 'console': return { id, action: 'console', ...(args.includes('--clear') ? { clear: true } : {}) };
    case 'errors': return { id, action: 'errors', ...(args.includes('--clear') ? { clear: true } : {}) };

    // Content
    case 'content': return { id, action: 'content', ...(args[1] ? { selector: args[1] } : {}) };

    // Network
    case 'network': {
      const sub = (args[1] || '').toLowerCase();
      if (sub === 'requests') return { id, action: 'requests', ...(args[2] ? { filter: args[2] } : {}), ...(args.includes('--clear') ? { clear: true } : {}) };
      if (sub === 'route') {
        const cmd = { id, action: 'route', url: args[2] };
        if (args.includes('--abort')) cmd.abort = true;
        else if (args[3]) {
          try { cmd.response = JSON.parse(args[3]); } catch { cmd.response = { body: args[3] }; }
        }
        return cmd;
      }
      if (sub === 'unroute') return { id, action: 'unroute', ...(args[2] ? { url: args[2] } : {}) };
      throw new Error(`Unknown network subcommand: ${sub}. Use: requests, route, unroute`);
    }

    // Find (semantic locators)
    case 'find': {
      const sub = (args[1] || '').toLowerCase();
      const subaction = args[3] || 'click';
      switch (sub) {
        case 'role': return { id, action: 'getbyrole', role: args[2], subaction, ...(args[4] ? { name: args[4] } : {}) };
        case 'text': return { id, action: 'getbytext', text: args[2], subaction };
        case 'label': return { id, action: 'getbylabel', label: args[2], subaction, ...(args[4] ? { value: args[4] } : {}) };
        case 'placeholder': return { id, action: 'getbyplaceholder', placeholder: args[2], subaction, ...(args[4] ? { value: args[4] } : {}) };
        case 'alt': return { id, action: 'getbyalttext', text: args[2], subaction };
        case 'title': return { id, action: 'getbytitle', text: args[2], subaction };
        case 'testid': return { id, action: 'getbytestid', testId: args[2], subaction, ...(args[4] ? { value: args[4] } : {}) };
        default:
          throw new Error(`Unknown find subcommand: ${sub}. Use: role, text, label, placeholder, alt, title, testid`);
      }
    }

    // Nth
    case 'nth': return { id, action: 'nth', selector: args[1], index: parseInt(args[2], 10), subaction: args[3] || 'click', ...(args[4] ? { value: args[4] } : {}) };

    // Mouse
    case 'mouse': {
      const sub = (args[1] || '').toLowerCase();
      if (sub === 'move') return { id, action: 'mousemove', x: parseFloat(args[2]), y: parseFloat(args[3]) };
      if (sub === 'down') return { id, action: 'mousedown', ...(args[2] ? { button: args[2] } : {}) };
      if (sub === 'up') return { id, action: 'mouseup', ...(args[2] ? { button: args[2] } : {}) };
      if (sub === 'wheel') return { id, action: 'wheel', ...(args[2] ? { deltaX: parseFloat(args[2]) } : {}), ...(args[3] ? { deltaY: parseFloat(args[3]) } : {}) };
      throw new Error(`Unknown mouse subcommand: ${sub}. Use: move, down, up, wheel`);
    }

    // Clipboard
    case 'clipboard': {
      const sub = (args[1] || 'read').toLowerCase();
      return { id, action: 'clipboard', operation: sub, ...(args[2] ? { text: args[2] } : {}) };
    }

    // Download
    case 'download': return { id, action: 'download', selector: args[1], path: args[2] };

    // Install (local command, not daemon)
    case 'install': {
      process.stderr.write('Installing Chromium browser...\n');
      try {
        execSync('npx playwright install chromium', { stdio: 'inherit', timeout: 120000 });
        process.stderr.write('Chromium installed successfully.\n');
      } catch (err) {
        process.stderr.write(`Installation failed: ${err.message}\n`);
      }
      process.exit(0);
    }

    // Session list (local command)
    case 'session': {
      if ((args[1] || '').toLowerCase() === 'list') {
        const files = fs.readdirSync(APP_DIR).filter(f => f.endsWith('.pid'));
        for (const f of files) {
          const name = f.replace('.pid', '');
          const running = isDaemonRunning(name);
          const port = getPortForSession(name);
          process.stdout.write(`${name}: ${running ? 'running' : 'stopped'} (port ${port})\n`);
        }
        process.exit(0);
      }
      throw new Error(`Unknown session subcommand: ${args[1]}. Use: list`);
    }

    default:
      throw new Error(`Unknown command: ${action}. Run without arguments for usage.`);
  }
}

// ---------------------------------------------------------------------------
// Output formatter
// ---------------------------------------------------------------------------

function formatOutput(response, jsonMode) {
  if (jsonMode) {
    process.stdout.write(JSON.stringify(response) + '\n');
    return;
  }

  if (!response.success) {
    process.stderr.write(`Error: ${response.error}\n`);
    return;
  }

  const data = response.data;
  if (data === undefined || data === null) {
    // No output needed for actions like close, click etc.
    return;
  }

  if (typeof data === 'string') {
    process.stdout.write(data + '\n');
    return;
  }

  if (typeof data === 'boolean' || typeof data === 'number') {
    process.stdout.write(String(data) + '\n');
    return;
  }

  // Object output - format nicely
  if (data.snapshot) {
    process.stdout.write(data.snapshot + '\n');
    return;
  }
  if (data.text !== undefined) {
    process.stdout.write(data.text + '\n');
    return;
  }
  if (data.html !== undefined) {
    process.stdout.write(data.html + '\n');
    return;
  }
  if (data.value !== undefined) {
    process.stdout.write(String(data.value) + '\n');
    return;
  }
  if (data.url !== undefined && Object.keys(data).length <= 2) {
    process.stdout.write(data.url + '\n');
    return;
  }
  if (data.title !== undefined && Object.keys(data).length <= 2) {
    process.stdout.write(data.title + '\n');
    return;
  }
  if (data.result !== undefined) {
    process.stdout.write(typeof data.result === 'string' ? data.result : JSON.stringify(data.result, null, 2));
    process.stdout.write('\n');
    return;
  }
  if (data.path !== undefined && data.path && Object.keys(data).length <= 2) {
    // Screenshot/pdf saved path
    process.stdout.write(`Saved: ${data.path}\n`);
    return;
  }

  // Warnings
  if (data.warnings && data.warnings.length > 0) {
    for (const w of data.warnings) {
      process.stderr.write(`Warning: ${w}\n`);
    }
  }

  // Default: JSON
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

function printUsage() {
  process.stderr.write(`agent-browser-win - Windows wrapper for agent-browser

Usage: agent-browser-win [options] <command> [args...]

Options:
  --session <name>     Use named session (default: "default")
  --headed             Show browser window
  --json               Output raw JSON
  --full, -f           Full page screenshot
  --proxy <url>        HTTP proxy
  --ignore-https-errors
  --executable-path <path>
  --raw <json>         Send raw JSON command to daemon

Commands:
  open <url>           Navigate to URL
  snapshot [-i] [-c]   Get page snapshot (-i = interactive only)
  click <ref>          Click element
  fill <ref> <text>    Clear and type text
  type <ref> <text>    Type text (no clear)
  press <key>          Press keyboard key
  screenshot [path]    Take screenshot
  get text|html|value|attr|title|url|count <ref> [attr]
  close                Close browser and daemon
  install              Install Chromium browser
  session list         List active sessions

  ... and all other agent-browser commands (scroll, drag, tab, state, etc.)

Examples:
  agent-browser-win open https://example.com
  agent-browser-win snapshot -i
  agent-browser-win click @e1
  agent-browser-win fill @e2 "hello"
  agent-browser-win --session test open https://example.com
  agent-browser-win --raw '{"id":"1","action":"navigate","url":"https://example.com"}'
`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  try {
    const { globalOpts, command, rawMode } = parseCliArgs(process.argv.slice(2));

    // Commands handled locally
    if (!command) process.exit(0);

    // Ensure command has an id
    if (!command.id) command.id = randomUUID().slice(0, 8);

    // Resolve safe session
    const session = resolveSession(globalOpts.session);

    // Ensure daemon is running
    const port = await ensureDaemon(session, globalOpts);

    // Send command
    const response = await sendCommand(port, command);

    // Format output
    formatOutput(response, globalOpts.json);

    // Exit with appropriate code
    process.exit(response.success ? 0 : 1);
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  }
}

main();
