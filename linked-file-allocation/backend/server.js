const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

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

/* Promise queue to serialize C binary invocations and keep disk_state.bin consistent */
let commandQueue = Promise.resolve();

function runCCommand(commandArgs) {
  const task = () =>
    new Promise((resolve, reject) => {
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
        reject(err);
        return;
      }

      const fullArgs = ['--state', STATE_FILE, '--json', ...commandArgs];
      const startTime = process.hrtime.bigint();

      execFile(binaryPath, fullArgs, { timeout: 5000 }, (error, stdout, stderr) => {
        const durationMs = Number(process.hrtime.bigint() - startTime) / 1e6;
        const exitCode = error && typeof error.code === 'number' ? error.code : 0;

        if (!stdout || !stdout.trim()) {
          const detail = stderr ? stderr.trim() : error ? error.message : 'Empty output from C program';
          const execErr = new Error(`C execution failed: ${detail}`);
          execErr.code = 'C_EXECUTION_ERROR';
          reject(execErr);
          return;
        }

        try {
          const parsed = JSON.parse(stdout);
          parsed.cExecution = {
            binary: path.basename(binaryPath),
            command: `${path.basename(binaryPath)} --state disk_state.bin --json ${commandArgs.join(' ')}`,
            durationMs: Number(durationMs.toFixed(2)),
            exitCode,
          };
          resolve(parsed);
        } catch (parseErr) {
          const err = new Error(`Invalid JSON returned by C program: ${parseErr.message}`);
          err.code = 'INVALID_C_OUTPUT';
          err.rawOutput = stdout;
          reject(err);
        }
      });
    });

  const next = commandQueue.then(task, task);
  commandQueue = next.catch(() => {});
  return next;
}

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
    service: 'Linked File Allocation Backend (Node.js + Express -> C Binary)',
    team: 34,
    binaryPath,
    binaryCompiled: binaryExists,
    stateFile: STATE_FILE,
  });
});

/* Get current disk status, blocks, and file directory from C */
async function handleGetStatus(req, res) {
  try {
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
  console.log('  Linked File Allocation Simulator - Express Backend (Team 34) ');
  console.log('===============================================================');
  console.log(`  Server URL      : http://localhost:${PORT}`);
  console.log(`  C Binary Path   : ${binaryPath}`);
  console.log(`  Binary Status   : ${fs.existsSync(binaryPath) ? 'COMPILED & READY' : 'NOT COMPILED YET'}`);
  console.log(`  Disk State File : ${STATE_FILE}`);
  console.log('===============================================================');
});
