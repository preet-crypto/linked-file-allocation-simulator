const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const app = express();
const PORT = process.env.PORT || 3000;

/* Paths relative to backend/ */
const C_DIR = path.resolve(__dirname, '..', 'c-program');
const FRONTEND_DIR = path.resolve(__dirname, '..', 'frontend');
const DATA_DIR = path.resolve(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'disk_state.bin');

/* Support both Ubuntu Linux binary and Windows .exe binary */
function resolveCBinaryPath() {
  const linuxBin = path.join(C_DIR, 'linked_allocation');
  const winBin = path.join(C_DIR, 'linked_allocation.exe');
  if (process.platform === 'win32' && fs.existsSync(winBin)) {
    return winBin;
  }
  if (fs.existsSync(linuxBin)) {
    return linuxBin;
  }
  if (fs.existsSync(winBin)) {
    return winBin;
  }
  return linuxBin;
}

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

app.use(cors());
app.use(express.json());
app.use(express.static(FRONTEND_DIR));

/* ============================================================================
 * Persistent C Daemon IPC + In-Memory State Cache
 * ============================================================================ */
let daemonProc = null;
let daemonBinaryName = 'linked_allocation';
let stdoutBuffer = '';
let activeWaiter = null;
let cachedDiskState = null;
let commandQueue = Promise.resolve();

function rejectActiveWaiter(err) {
  if (!activeWaiter) return;
  const w = activeWaiter;
  activeWaiter = null;
  clearTimeout(w.timeoutId);
  w.reject(err);
}

function ensureDaemon() {
  if (daemonProc && !daemonProc.killed && daemonProc.exitCode === null) {
    return daemonProc;
  }

  const binaryPath = resolveCBinaryPath();
  if (!fs.existsSync(binaryPath)) {
    const compileCmd =
      process.platform === 'win32'
        ? 'gcc -Wall -Wextra -std=c11 c-program/linked_allocation.c -o c-program/linked_allocation.exe'
        : 'gcc -Wall -Wextra -std=c11 c-program/linked_allocation.c -o c-program/linked_allocation';
    const err = new Error(
      `Compiled C binary not found at ${binaryPath}. Compile it first using: ${compileCmd}`
    );
    err.code = 'BINARY_NOT_FOUND';
    throw err;
  }

  daemonBinaryName = path.basename(binaryPath);
  stdoutBuffer = '';

  const proc = spawn(binaryPath, ['--state', STATE_FILE, '--daemon'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk;
    let nlIdx;
    while ((nlIdx = stdoutBuffer.indexOf('\n')) !== -1) {
      const line = stdoutBuffer.slice(0, nlIdx).trim();
      stdoutBuffer = stdoutBuffer.slice(nlIdx + 1);
      if (!line || !activeWaiter) continue;

      const waiter = activeWaiter;
      activeWaiter = null;
      clearTimeout(waiter.timeoutId);

      const durationMs = Number((Number(process.hrtime.bigint() - waiter.startTime) / 1e6).toFixed(2));
      try {
        const parsed = JSON.parse(line);
        const exitCode = parsed.success ? 0 : 1;
        parsed.cExecution = {
          binary: daemonBinaryName,
          command: waiter.cmdArgs.join(' '),
          action: waiter.cmdArgs[0] || 'status',
          args: waiter.cmdArgs.slice(1),
          durationMs,
          exitCode,
          mode: 'persistent-daemon',
        };
        if (parsed.disk && Array.isArray(parsed.blocks)) {
          cachedDiskState = {
            disk: parsed.disk,
            blocks: parsed.blocks,
            files: parsed.files || [],
          };
        }
        waiter.resolve(parsed);
      } catch (parseErr) {
        const err = new Error(`Invalid JSON from C daemon: ${parseErr.message}`);
        err.code = 'INVALID_C_OUTPUT';
        waiter.reject(err);
      }
    }
  });

  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (errChunk) => {
    console.error('[C Daemon stderr]', errChunk.trim());
  });

  proc.on('error', (err) => {
    if (daemonProc === proc) daemonProc = null;
    rejectActiveWaiter(err);
  });

  proc.on('exit', (code) => {
    if (daemonProc === proc) daemonProc = null;
    rejectActiveWaiter(new Error(`C daemon exited unexpectedly (code ${code})`));
  });

  daemonProc = proc;
  return proc;
}

function runCCommand(commandArgs) {
  const sanitized = commandArgs.map((arg) => String(arg).replace(/[\t\r\n]/g, ' '));
  const task = () =>
    new Promise((resolve, reject) => {
      let proc;
      try {
        proc = ensureDaemon();
      } catch (err) {
        reject(err);
        return;
      }

      const startTime = process.hrtime.bigint();
      const timeoutId = setTimeout(() => {
        if (activeWaiter) {
          activeWaiter = null;
          try {
            proc.kill();
          } catch {
            // ignore
          }
          daemonProc = null;
          const err = new Error('C daemon timed out waiting for response.');
          err.code = 'C_TIMEOUT';
          reject(err);
        }
      }, 5000);

      activeWaiter = {
        resolve,
        reject,
        cmdArgs: sanitized,
        startTime,
        timeoutId,
      };

      proc.stdin.write(`${sanitized.join('\t')}\n`, (writeErr) => {
        if (writeErr) {
          rejectActiveWaiter(writeErr);
        }
      });
    });

  const next = commandQueue.then(task, task);
  commandQueue = next.catch(() => {});
  return next;
}

/* Warm up persistent C process on boot if compiled */
try {
  if (fs.existsSync(resolveCBinaryPath())) {
    ensureDaemon();
  }
} catch {
  // Handled cleanly on health/API calls
}

process.on('SIGINT', () => {
  if (daemonProc) {
    try {
      daemonProc.stdin.end('quit\n');
    } catch {
      // ignore
    }
  }
  process.exit(0);
});

process.on('SIGTERM', () => {
  if (daemonProc) {
    try {
      daemonProc.stdin.end('quit\n');
    } catch {
      // ignore
    }
  }
  process.exit(0);
});

/* Map C JSON failure messages to appropriate HTTP status codes */
function getErrorStatusCode(result) {
  const msg = (result && result.message ? result.message : '').toLowerCase();
  if (msg.includes('not found') || msg.includes('does not exist')) return 404;
  if (msg.includes('already exists')) return 409;
  return 400;
}

function handleServerError(res, err) {
  console.error('[Backend Error]', err.message);
  if (err.code === 'BINARY_NOT_FOUND') {
    return res.status(503).json({
      success: false,
      message: err.message,
      code: err.code,
    });
  }
  return res.status(500).json({
    success: false,
    message: err.message || 'Internal server error',
    code: err.code || 'INTERNAL_ERROR',
  });
}

/* Health Check */
app.get('/api/health', (req, res) => {
  const binaryPath = resolveCBinaryPath();
  const binaryExists = fs.existsSync(binaryPath);
  res.json({
    success: true,
    service: 'Linked File Allocation Backend (Express -> Persistent C Daemon)',
    binaryPath,
    binaryCompiled: binaryExists,
    daemonActive: Boolean(daemonProc && daemonProc.exitCode === null),
    stateFile: STATE_FILE,
  });
});

/* Get current disk status, blocks, and file directory (uses cache unless ?fresh=1) */
async function handleGetStatus(req, res) {
  try {
    const forceFresh = req.query.fresh === '1';
    if (!forceFresh && cachedDiskState) {
      return res.status(200).json({
        success: true,
        action: 'status',
        message: 'Disk state served from backend cache.',
        ...cachedDiskState,
        highlight: null,
        cExecution: null,
      });
    }
    const result = await runCCommand(['status']);
    return res.status(result.success ? 200 : 500).json(result);
  } catch (err) {
    return handleServerError(res, err);
  }
}

app.get('/api/disk', handleGetStatus);
app.get('/api/status', handleGetStatus);

/* Display all files */
app.get('/api/files', async (req, res) => {
  try {
    const forceFresh = req.query.fresh === '1';
    if (!forceFresh && cachedDiskState) {
      return res.status(200).json({
        success: true,
        action: 'list',
        message: 'Files loaded from backend cache.',
        ...cachedDiskState,
        highlight: null,
        cExecution: null,
      });
    }
    const result = await runCCommand(['list']);
    return res.status(result.success ? 200 : 500).json(result);
  } catch (err) {
    return handleServerError(res, err);
  }
});

/* Create a new file using C linked allocation */
app.post('/api/files', async (req, res) => {
  try {
    const rawName = req.body && req.body.name !== undefined ? String(req.body.name).trim() : '';
    const numBlocks = req.body && req.body.blocks !== undefined ? Number(req.body.blocks) : NaN;
    const mode = req.body && req.body.mode === 'sequential' ? 'sequential' : 'random';

    if (!rawName) {
      return res.status(400).json({
        success: false,
        action: 'create',
        message: 'File name is required.',
      });
    }

    if (!Number.isInteger(numBlocks) || numBlocks < 1) {
      return res.status(400).json({
        success: false,
        action: 'create',
        message: 'Number of blocks must be a positive integer (>= 1).',
      });
    }

    const result = await runCCommand(['create', rawName, String(numBlocks), mode]);
    if (!result.success) {
      return res.status(getErrorStatusCode(result)).json(result);
    }
    return res.status(201).json(result);
  } catch (err) {
    return handleServerError(res, err);
  }
});

/* Search for a file by name */
app.get('/api/files/:name', async (req, res) => {
  try {
    const fileName = decodeURIComponent(req.params.name || '').trim();
    if (!fileName) {
      return res.status(400).json({
        success: false,
        action: 'search',
        message: 'File name parameter is required.',
      });
    }

    const result = await runCCommand(['search', fileName]);
    if (!result.success) {
      return res.status(getErrorStatusCode(result)).json(result);
    }
    return res.status(200).json(result);
  } catch (err) {
    return handleServerError(res, err);
  }
});

/* Delete a file and release its disk blocks */
app.delete('/api/files/:name', async (req, res) => {
  try {
    const fileName = decodeURIComponent(req.params.name || '').trim();
    if (!fileName) {
      return res.status(400).json({
        success: false,
        action: 'delete',
        message: 'File name parameter is required.',
      });
    }

    const result = await runCCommand(['delete', fileName]);
    if (!result.success) {
      return res.status(getErrorStatusCode(result)).json(result);
    }
    return res.status(200).json(result);
  } catch (err) {
    return handleServerError(res, err);
  }
});

/* Reset / Re-initialize disk with optional block count */
app.post('/api/disk/reset', async (req, res) => {
  try {
    const totalBlocks =
      req.body && req.body.totalBlocks !== undefined ? Number(req.body.totalBlocks) : 32;
    if (!Number.isInteger(totalBlocks) || totalBlocks < 8 || totalBlocks > 64) {
      return res.status(400).json({
        success: false,
        action: 'init',
        message: 'Total disk blocks must be an integer between 8 and 64.',
      });
    }

    const result = await runCCommand(['init', String(totalBlocks)]);
    if (!result.success) {
      return res.status(400).json(result);
    }
    return res.status(200).json(result);
  } catch (err) {
    return handleServerError(res, err);
  }
});

/* Fallback to frontend index.html */
app.get('*', (req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

app.listen(PORT, () => {
  const binaryPath = resolveCBinaryPath();
  console.log('===============================================================');
  console.log('  Linked File Allocation Simulator - Express Backend           ');
  console.log('===============================================================');
  console.log(`  Server URL      : http://localhost:${PORT}`);
  console.log(`  C Binary Path   : ${binaryPath}`);
  console.log(`  Binary Status   : ${fs.existsSync(binaryPath) ? 'COMPILED & READY (DAEMON IPC)' : 'NOT COMPILED YET'}`);
  console.log(`  Disk State File : ${STATE_FILE}`);
  console.log('===============================================================');
});
