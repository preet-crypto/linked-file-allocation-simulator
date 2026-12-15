/* ============================================================================
 * Linked File Allocation Simulator - Frontend Controller
 * Communicates strictly with Node.js/Express REST API -> Compiled C Binary
 * ============================================================================ */

const API_BASE = '/api';

/* Application State (synced from C Backend) */
let appState = {
  disk: null,
  blocks: [],
  files: [],
  highlightedFile: null,
  highlightedSequence: [],
  newlyAllocatedBlocks: new Set(),
};

/* DOM Elements */
const engineStatusEl = document.getElementById('engineStatus');
const engineStatusTextEl = document.getElementById('engineStatusText');
const statTotalBlocksEl = document.getElementById('statTotalBlocks');
const statUsedBlocksEl = document.getElementById('statUsedBlocks');
const statFreeBlocksEl = document.getElementById('statFreeBlocks');
const statFileCountEl = document.getElementById('statFileCount');
const statUtilizationEl = document.getElementById('statUtilization');
const utilProgressBarEl = document.getElementById('utilProgressBar');
const utilProgressBarWrapEl = document.getElementById('utilProgressBarWrap');
const utilSubtextEl = document.getElementById('utilSubtext');
const cTraceCommandEl = document.getElementById('cTraceCommand');
const cTraceTimeEl = document.getElementById('cTraceTime');

const diskSizeSelectEl = document.getElementById('diskSizeSelect');
const resetDiskBtn = document.getElementById('resetDiskBtn');
const refreshFilesBtn = document.getElementById('refreshFilesBtn');

const createFileForm = document.getElementById('createFileForm');
const fileNameInput = document.getElementById('fileNameInput');
const blockCountInput = document.getElementById('blockCountInput');
const allocModeSelect = document.getElementById('allocModeSelect');
const createResultBox = document.getElementById('createResultBox');

const searchFileForm = document.getElementById('searchFileForm');
const searchFileInput = document.getElementById('searchFileInput');
const searchResultBox = document.getElementById('searchResultBox');

const deleteFileForm = document.getElementById('deleteFileForm');
const deleteFileSelect = document.getElementById('deleteFileSelect');
const deleteResultBox = document.getElementById('deleteResultBox');

const diskStageEl = document.getElementById('diskStage');
const diskGridEl = document.getElementById('diskGrid');
const linkSvgOverlayEl = document.getElementById('linkSvgOverlay');
const seqChainContainerEl = document.getElementById('seqChainContainer');
const activeHighlightLabelEl = document.getElementById('activeHighlightLabel');
const clearHighlightBtn = document.getElementById('clearHighlightBtn');
const filesTableBodyEl = document.getElementById('filesTableBody');
const toastContainerEl = document.getElementById('toastContainer');

/* ============================================================================
 * Utilities
 * ============================================================================ */
function hashFileHue(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) % 360;
  }
  return hash;
}

function formatSequenceText(seq) {
  if (!seq || seq.length === 0) return 'NULL';
  return `${seq.map((b) => `Block ${b}`).join(' → ')} → NULL`;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  toastContainerEl.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(8px)';
    toast.style.transition = 'all 0.25s ease';
    setTimeout(() => toast.remove(), 260);
  }, 3600);
}

function setResultBox(boxEl, isSuccess, htmlContent) {
  boxEl.className = `result-box ${isSuccess ? 'success' : 'error'}`;
  boxEl.innerHTML = htmlContent;
}

function updateCTrace(cExecution) {
  if (!cExecution) return;
  cTraceCommandEl.textContent = `./${cExecution.command}`;
  cTraceTimeEl.textContent = `${cExecution.durationMs} ms (exit ${cExecution.exitCode})`;
}

/* ============================================================================
 * API Helpers
 * ============================================================================ */
async function apiRequest(endpoint, options = {}) {
  const response = await fetch(`${API_BASE}${endpoint}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await response.json();
  if (data.cExecution) {
    updateCTrace(data.cExecution);
  }
  return { ok: response.ok, status: response.status, data };
}

async function checkEngineHealth() {
  try {
    const { ok, data } = await apiRequest('/health');
    if (ok && data.binaryCompiled) {
      engineStatusEl.className = 'engine-status online';
      engineStatusTextEl.textContent = 'C Engine Ready';
      return true;
    }
    engineStatusEl.className = 'engine-status offline';
    engineStatusTextEl.textContent = 'C Binary Missing';
    showToast('Compiled C binary not found. Compile linked_allocation.c with GCC.', 'error');
    return false;
  } catch {
    engineStatusEl.className = 'engine-status offline';
    engineStatusTextEl.textContent = 'Backend Offline';
    return false;
  }
}

async function loadDiskState(preserveHighlight = true) {
  try {
    const { ok, data } = await apiRequest('/disk');
    if (!ok || !data.success) {
      showToast(data.message || 'Unable to load disk state from C binary.', 'error');
      return;
    }
    applyBackendSnapshot(data, preserveHighlight);
  } catch (err) {
    showToast('Failed to reach Express backend.', 'error');
  }
}

function applyBackendSnapshot(data, preserveHighlight = true) {
  appState.disk = data.disk;
  appState.blocks = data.blocks || [];
  appState.files = data.files || [];

  if (!preserveHighlight) {
    appState.highlightedFile = null;
    appState.highlightedSequence = [];
  } else if (appState.highlightedFile) {
    const stillExists = appState.files.find((f) => f.name === appState.highlightedFile);
    if (stillExists) {
      appState.highlightedSequence = stillExists.sequence;
    } else {
      appState.highlightedFile = null;
      appState.highlightedSequence = [];
    }
  }

  renderDashboard();
  renderDiskGrid();
  renderFilesTable();
  renderDeleteDropdown();
  renderSequenceBar();
}

/* ============================================================================
 * Renderers
 * ============================================================================ */
function renderDashboard() {
  const d = appState.disk;
  if (!d) return;

  statTotalBlocksEl.textContent = d.totalBlocks;
  statUsedBlocksEl.textContent = d.usedBlocks;
  statFreeBlocksEl.textContent = d.freeBlocks;
  statFileCountEl.textContent = d.fileCount;

  const util = Number(d.utilization || 0).toFixed(1);
  statUtilizationEl.textContent = `${util}%`;
  utilProgressBarEl.style.width = `${Math.min(100, Number(util))}%`;
  utilProgressBarWrapEl.setAttribute('aria-valuenow', util);
  utilSubtextEl.textContent = `${d.usedBlocks} of ${d.totalBlocks} blocks occupied`;

  if ([16, 24, 32, 48, 64].includes(d.totalBlocks)) {
    diskSizeSelectEl.value = String(d.totalBlocks);
  }
}

function renderDiskGrid() {
  diskGridEl.innerHTML = '';
  const activeSeqSet = new Set(appState.highlightedSequence);
  const hasHighlight = appState.highlightedSequence.length > 0;
  const startId = hasHighlight ? appState.highlightedSequence[0] : -1;
  const endId = hasHighlight ? appState.highlightedSequence[appState.highlightedSequence.length - 1] : -1;

  appState.blocks.forEach((blk) => {
    const card = document.createElement('div');
    const isHighlighted = activeSeqSet.has(blk.blockId);
    const classes = ['disk-block', blk.isAllocated ? 'allocated' : 'free'];

    if (isHighlighted) {
      classes.push('highlighted');
    } else if (hasHighlight) {
      classes.push('dimmed');
    }

    if (appState.newlyAllocatedBlocks.has(blk.blockId)) {
      classes.push('pulse-in');
    }

    card.className = classes.join(' ');
    card.dataset.blockId = String(blk.blockId);

    if (blk.isAllocated) {
      card.style.setProperty('--file-hue', hashFileHue(blk.fileName));
      card.title = `Click to highlight file "${blk.fileName}"`;
      card.addEventListener('click', () => highlightFileByName(blk.fileName));
    }

    let badgeHtml = '';
    if (isHighlighted && blk.blockId === startId) {
      badgeHtml = '<span class="block-badge head">HEAD</span>';
    } else if (isHighlighted && blk.blockId === endId) {
      badgeHtml = '<span class="block-badge tail">TAIL</span>';
    }

    const nextText = blk.isAllocated
      ? blk.nextBlock === -1
        ? 'next → NULL'
        : `next → #${blk.nextBlock}`
      : 'next → -1';

    card.innerHTML = `
      <div class="block-top">
        <span class="block-id">Block #${blk.blockId}</span>
        ${badgeHtml}
      </div>
      <div class="block-file">${blk.isAllocated ? escapeHtml(blk.fileName) : 'FREE'}</div>
      <div class="block-next">${nextText}</div>
    `;

    diskGridEl.appendChild(card);
  });

  if (hasHighlight && appState.highlightedFile) {
    activeHighlightLabelEl.textContent = `Chain: ${appState.highlightedFile}`;
    activeHighlightLabelEl.classList.remove('hidden');
    clearHighlightBtn.classList.remove('hidden');
  } else {
    activeHighlightLabelEl.classList.add('hidden');
    clearHighlightBtn.classList.add('hidden');
  }

  requestAnimationFrame(() => {
    drawLinkArrows(appState.highlightedSequence, diskGridEl, linkSvgOverlayEl, diskStageEl, 'main');
  });
}

function drawLinkArrows(sequence, gridEl, svgEl, stageEl, markerPrefix) {
  svgEl.innerHTML = '';
  if (!sequence || sequence.length < 2) return;

  const stageRect = stageEl.getBoundingClientRect();
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  const markerId = `${markerPrefix}ArrowHead`;

  defs.innerHTML = `
    <marker id="${markerId}" markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto">
      <path d="M 0 1 L 8 4.5 L 0 8 z" fill="#22d3ee"></path>
    </marker>
  `;
  svgEl.appendChild(defs);

  for (let i = 0; i < sequence.length - 1; i++) {
    const fromEl = gridEl.querySelector(`[data-block-id="${sequence[i]}"]`);
    const toEl = gridEl.querySelector(`[data-block-id="${sequence[i + 1]}"]`);
    if (!fromEl || !toEl) continue;

    const r1 = fromEl.getBoundingClientRect();
    const r2 = toEl.getBoundingClientRect();

    const x1 = r1.left - stageRect.left + r1.width / 2;
    const y1 = r1.top - stageRect.top + r1.height / 2;
    const x2 = r2.left - stageRect.left + r2.width / 2;
    const y2 = r2.top - stageRect.top + r2.height / 2;

    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;

    /* Shorten start and end slightly so arrowheads land neatly near block edges */
    const pad = Math.min(26, dist * 0.25);
    const sx = x1 + ux * pad;
    const sy = y1 + uy * pad;
    const ex = x2 - ux * pad;
    const ey = y2 - uy * pad;

    /* Curve perpendicular to segment so overlapping links separate cleanly */
    const curveOffset = Math.min(34, Math.max(14, dist * 0.14)) * (i % 2 === 0 ? -1 : 1);
    const cx = (sx + ex) / 2 - uy * curveOffset;
    const cy = (sy + ey) / 2 + ux * curveOffset;

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M ${sx} ${sy} Q ${cx} ${cy} ${ex} ${ey}`);
    path.setAttribute('class', 'link-path');
    path.setAttribute('marker-end', `url(#${markerId})`);
    path.style.animationDelay = `${i * 110}ms`;
    svgEl.appendChild(path);

    /* Step order badge at curve midpoint */
    const mx = 0.25 * sx + 0.5 * cx + 0.25 * ex;
    const my = 0.25 * sy + 0.5 * cy + 0.25 * ey;

    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', mx);
    circle.setAttribute('cy', my);
    circle.setAttribute('r', '9');
    circle.setAttribute('class', 'link-step-badge');
    svgEl.appendChild(circle);

    const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    label.setAttribute('x', mx);
    label.setAttribute('y', my);
    label.setAttribute('class', 'link-step-text');
    label.textContent = String(i + 1);
    svgEl.appendChild(label);
  }
}

function renderSequenceBar() {
  const seq = appState.highlightedSequence;
  if (!seq || seq.length === 0) {
    seqChainContainerEl.innerHTML =
      '<span class="seq-placeholder">Create, search, or click a file to inspect its block pointer sequence.</span>';
    return;
  }

  const chips = seq
    .map((id) => `<span class="seq-chip">Block ${id}</span>`)
    .join('<span class="seq-arrow">→</span>');

  seqChainContainerEl.innerHTML = `${chips}<span class="seq-arrow">→</span><span class="seq-chip null-chip">NULL (-1)</span>`;
}

function renderFilesTable() {
  if (!appState.files || appState.files.length === 0) {
    filesTableBodyEl.innerHTML =
      '<tr><td colspan="6" class="empty-table">No files allocated yet. Create a file above to get started.</td></tr>';
    return;
  }

  filesTableBodyEl.innerHTML = appState.files
    .map((file) => {
      const hue = hashFileHue(file.name);
      const seqText = formatSequenceText(file.sequence);
      return `
        <tr>
          <td>
            <span class="file-name-cell">
              <span class="file-color-dot" style="background: hsl(${hue}, 82%, 60%)"></span>
              ${escapeHtml(file.name)}
            </span>
          </td>
          <td class="mono">Block ${file.startBlock}</td>
          <td class="mono">${file.blockCount}</td>
          <td class="mono text-cyan">${escapeHtml(seqText)}</td>
          <td><span class="status-badge">${escapeHtml(file.status || 'Allocated')}</span></td>
          <td>
            <div class="row-actions">
              <button class="btn btn-ghost btn-sm" type="button" data-highlight="${escapeHtml(file.name)}">Trace</button>
              <button class="btn btn-outline-danger btn-sm" type="button" data-delete="${escapeHtml(file.name)}">Delete</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  filesTableBodyEl.querySelectorAll('[data-highlight]').forEach((btn) => {
    btn.addEventListener('click', () => {
      highlightFileByName(btn.dataset.highlight);
      diskStageEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });

  filesTableBodyEl.querySelectorAll('[data-delete]').forEach((btn) => {
    btn.addEventListener('click', () => performDeleteFile(btn.dataset.delete));
  });
}

function renderDeleteDropdown() {
  const prev = deleteFileSelect.value;
  deleteFileSelect.innerHTML = '<option value="">-- Select a file --</option>';
  appState.files.forEach((f) => {
    const opt = document.createElement('option');
    opt.value = f.name;
    opt.textContent = `${f.name} (${f.blockCount} blocks)`;
    deleteFileSelect.appendChild(opt);
  });
  if (appState.files.some((f) => f.name === prev)) {
    deleteFileSelect.value = prev;
  }
}

function highlightFileByName(name) {
  const file = appState.files.find((f) => f.name === name);
  if (!file) return;
  appState.highlightedFile = file.name;
  appState.highlightedSequence = file.sequence;
  renderDiskGrid();
  renderSequenceBar();
}

/* ============================================================================
 * Event Handlers (Create, Search, Delete, Reset)
 * ============================================================================ */
createFileForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = fileNameInput.value.trim();
  const blocks = Number(blockCountInput.value);
  const mode = allocModeSelect.value;

  if (!name) {
    setResultBox(createResultBox, false, '<strong>Validation Error:</strong> Please enter a file name.');
    return;
  }
  if (/[/\\"']/.test(name)) {
    setResultBox(createResultBox, false, '<strong>Validation Error:</strong> File name cannot contain slashes or quotes.');
    return;
  }
  if (!Number.isInteger(blocks) || blocks < 1) {
    setResultBox(createResultBox, false, '<strong>Validation Error:</strong> Enter a valid positive integer for blocks.');
    return;
  }

  try {
    const { ok, data } = await apiRequest('/files', {
      method: 'POST',
      body: JSON.stringify({ name, blocks, mode }),
    });

    if (!ok || !data.success) {
      setResultBox(createResultBox, false, `<strong>Allocation Failed:</strong> ${escapeHtml(data.message)}`);
      showToast(data.message, 'error');
      return;
    }

    const seq = data.highlight ? data.highlight.sequence : [];
    appState.highlightedFile = name;
    appState.highlightedSequence = seq;
    appState.newlyAllocatedBlocks = new Set(seq);

    applyBackendSnapshot(data, true);
    setTimeout(() => {
      appState.newlyAllocatedBlocks.clear();
    }, 600);

    setResultBox(
      createResultBox,
      true,
      `<strong>File Created:</strong> ${escapeHtml(name)} (${blocks} blocks)
       <div class="seq-text">${escapeHtml(formatSequenceText(seq))}</div>`
    );
    showToast(`File "${name}" allocated across ${blocks} linked blocks.`, 'success');

    fileNameInput.value = '';
    blockCountInput.value = '';
  } catch (err) {
    setResultBox(createResultBox, false, '<strong>Error:</strong> Could not communicate with backend API.');
    showToast('Backend connection error.', 'error');
  }
});

searchFileForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = searchFileInput.value.trim();
  if (!name) {
    setResultBox(searchResultBox, false, '<strong>Validation Error:</strong> Enter a file name to search.');
    return;
  }

  try {
    const { ok, data } = await apiRequest(`/files/${encodeURIComponent(name)}`);
    if (!ok || !data.success || !data.highlight) {
      appState.highlightedFile = null;
      appState.highlightedSequence = [];
      renderDiskGrid();
      renderSequenceBar();
      setResultBox(
        searchResultBox,
        false,
        `<strong>Status: NOT FOUND</strong><br/>File <code>${escapeHtml(name)}</code> does not exist on disk.`
      );
      showToast(`File "${name}" not found.`, 'error');
      return;
    }

    const h = data.highlight;
    appState.highlightedFile = h.name;
    appState.highlightedSequence = h.sequence;
    applyBackendSnapshot(data, true);

    setResultBox(
      searchResultBox,
      true,
      `<strong>Status: FOUND</strong> — <strong>${escapeHtml(h.name)}</strong><br/>
       Starting Block: <code>Block ${h.startBlock}</code> | Allocated Blocks: <code>${h.sequence.join(', ')}</code>
       <div class="seq-text">${escapeHtml(formatSequenceText(h.sequence))}</div>`
    );
    showToast(`Highlighted linked chain for "${h.name}".`, 'info');
  } catch (err) {
    setResultBox(searchResultBox, false, '<strong>Error:</strong> Failed to search via backend API.');
  }
});

async function performDeleteFile(name) {
  if (!name) {
    setResultBox(deleteResultBox, false, '<strong>Validation Error:</strong> Select a file to delete.');
    return;
  }

  try {
    const { ok, data } = await apiRequest(`/files/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    });

    if (!ok || !data.success) {
      setResultBox(deleteResultBox, false, `<strong>Delete Failed:</strong> ${escapeHtml(data.message)}`);
      showToast(data.message, 'error');
      return;
    }

    const released = data.highlight && data.highlight.sequence ? data.highlight.sequence : [];
    if (appState.highlightedFile === name) {
      appState.highlightedFile = null;
      appState.highlightedSequence = [];
    }

    applyBackendSnapshot(data, true);
    setResultBox(
      deleteResultBox,
      true,
      `<strong>File Deleted:</strong> ${escapeHtml(name)}<br/>
       Released Blocks: <code>${released.length ? released.join(', ') : 'None'}</code>`
    );
    showToast(`Deleted "${name}" and released ${released.length} blocks.`, 'success');
  } catch (err) {
    setResultBox(deleteResultBox, false, '<strong>Error:</strong> Failed to delete via backend API.');
  }
}

deleteFileForm.addEventListener('submit', (e) => {
  e.preventDefault();
  performDeleteFile(deleteFileSelect.value);
});

clearHighlightBtn.addEventListener('click', () => {
  appState.highlightedFile = null;
  appState.highlightedSequence = [];
  renderDiskGrid();
  renderSequenceBar();
});

refreshFilesBtn.addEventListener('click', () => {
  loadDiskState(true);
  showToast('Synchronized directory with C binary.', 'info');
});

resetDiskBtn.addEventListener('click', async () => {
  const totalBlocks = Number(diskSizeSelectEl.value) || 32;
  try {
    const { ok, data } = await apiRequest('/disk/reset', {
      method: 'POST',
      body: JSON.stringify({ totalBlocks }),
    });
    if (!ok || !data.success) {
      showToast(data.message || 'Reset failed.', 'error');
      return;
    }
    createResultBox.classList.add('hidden');
    searchResultBox.classList.add('hidden');
    deleteResultBox.classList.add('hidden');
    applyBackendSnapshot(data, false);
    showToast(`Disk initialized with ${totalBlocks} free blocks.`, 'success');
  } catch (err) {
    showToast('Failed to reset disk.', 'error');
  }
});

window.addEventListener('resize', () => {
  requestAnimationFrame(() => {
    drawLinkArrows(appState.highlightedSequence, diskGridEl, linkSvgOverlayEl, diskStageEl, 'main');
    renderAlgoStep(algoCurrentStep);
  });
});

/* ============================================================================
 * 8. ALGORITHM STEP-BY-STEP VISUALIZATION ENGINE
 * ============================================================================ */
const algoPrevBtn = document.getElementById('algoPrevBtn');
const algoPlayBtn = document.getElementById('algoPlayBtn');
const algoPauseBtn = document.getElementById('algoPauseBtn');
const algoNextBtn = document.getElementById('algoNextBtn');
const algoResetBtn = document.getElementById('algoResetBtn');
const algoStepperEl = document.getElementById('algoStepper');
const algoDirEntryEl = document.getElementById('algoDirEntry');
const algoDiskWrapEl = document.getElementById('algoDiskWrap');
const algoBlocksGridEl = document.getElementById('algoBlocksGrid');
const algoSvgOverlayEl = document.getElementById('algoSvgOverlay');
const algoStepCaptionEl = document.getElementById('algoStepCaption');
const algoStepBadgeEl = document.getElementById('algoStepBadge');
const algoPseudocodeEl = document.getElementById('algoPseudocode');

const ALGO_CODE_LINES = [
  '1. // Validate request & check free blocks',
  '2. if (free_blocks < req_blocks) return ERR_FULL;',
  '3. // Scan & select scattered free blocks',
  '4. selected = pick_free_blocks(disk, req_blocks);',
  '5. // Allocate blocks & connect via next pointers',
  '6. for (i = 0; i < req_blocks; i++) {',
  '7.     curr->is_allocated = 1; prev->next = curr;',
  '8. } curr->next = NULL; dir->head = first;',
  '9. // Traverse chain from head to NULL',
  '10. for (p = dir->head; p != NULL; p = p->next) visit(p);',
  '11. // Delete file & release blocks back to free pool',
  '12. while (p != NULL) { tmp = p->next; free_block(p); p = tmp; }',
];

const ALGO_STEPS = [
  {
    title: '0. Initial State',
    dir: 'Directory: [sys.log: start=1 -> 4] | Free: 10/12 blocks',
    caption: 'Initial disk with 12 blocks. Blocks #1 and #4 belong to "sys.log", leaving 10 scattered free blocks.',
    activeLines: [],
    blocks: (i) => (i === 1 || i === 4 ? { state: 'allocated', label: 'sys.log', next: i === 1 ? '4' : 'NULL' } : { state: 'free', label: 'FREE', next: '-1' }),
    chain: [],
    highlightBlock: -1,
  },
  {
    title: '1. File Creation Request',
    dir: 'Request: create_file("demo.txt", 4 blocks) | Check free_blocks (10 >= 4)',
    caption: 'Step 1 (File Creation): User requests 4 blocks for "demo.txt". C verifies filename uniqueness and checks free_blocks (10 >= 4).',
    activeLines: [0, 1],
    blocks: (i) => (i === 1 || i === 4 ? { state: 'allocated', label: 'sys.log', next: i === 1 ? '4' : 'NULL' } : { state: 'free', label: 'FREE', next: '-1' }),
    chain: [],
    highlightBlock: -1,
  },
  {
    title: '2. Finding Free Blocks',
    dir: 'Candidates Found: [Block 5, Block 9, Block 2, Block 7]',
    caption: 'Step 2 (Finding Free Blocks): The allocator scans free indices and selects 4 non-contiguous blocks: 5, 9, 2, and 7.',
    activeLines: [2, 3],
    blocks: (i) => {
      if (i === 1 || i === 4) return { state: 'allocated', label: 'sys.log', next: i === 1 ? '4' : 'NULL' };
      if ([5, 9, 2, 7].includes(i)) return { state: 'candidate', label: 'CANDIDATE', next: '?' };
      return { state: 'free', label: 'FREE', next: '-1' };
    },
    chain: [],
    highlightBlock: -1,
  },
  {
    title: '3. Allocating Blocks',
    dir: 'Marking Blocks 5, 9, 2, 7 as is_allocated = 1 ("demo.txt")',
    caption: 'Step 3 (Allocating Blocks): Each selected block is marked occupied and labeled with file_name = "demo.txt".',
    activeLines: [4, 5, 6],
    blocks: (i) => {
      if (i === 1 || i === 4) return { state: 'allocated', label: 'sys.log', next: i === 1 ? '4' : 'NULL' };
      if ([5, 9, 2, 7].includes(i)) return { state: 'allocated', label: 'demo.txt', next: 'pending' };
      return { state: 'free', label: 'FREE', next: '-1' };
    },
    chain: [],
    highlightBlock: -1,
  },
  {
    title: '4. Connecting Pointers',
    dir: 'demo.txt | start: Block 5 | end: Block 7 | 5 → 9 → 2 → 7 → NULL',
    caption: 'Step 4 (Connecting Blocks): Pointers are linked: B5→B9, B9→B2, B2→B7, and B7→NULL (-1). Directory stores head = &B5.',
    activeLines: [6, 7],
    blocks: (i) => {
      if (i === 1 || i === 4) return { state: 'allocated', label: 'sys.log', next: i === 1 ? '4' : 'NULL' };
      const nextMap = { 5: '9', 9: '2', 2: '7', 7: 'NULL' };
      if (nextMap[i]) return { state: 'allocated', label: 'demo.txt', next: nextMap[i] };
      return { state: 'free', label: 'FREE', next: '-1' };
    },
    chain: [5, 9, 2, 7],
    highlightBlock: -1,
  },
  {
    title: '5. Traversing Linked List',
    dir: 'Traversing: head(B5) → B9 → B2 → B7 → NULL',
    caption: 'Step 5 (Traversing Chain): To read or search "demo.txt", C starts at dir->head (Block 5) and follows curr = curr->next until NULL.',
    activeLines: [8, 9],
    blocks: (i) => {
      if (i === 1 || i === 4) return { state: 'allocated', label: 'sys.log', next: i === 1 ? '4' : 'NULL' };
      const nextMap = { 5: '9', 9: '2', 2: '7', 7: 'NULL' };
      if (nextMap[i]) return { state: 'traversing', label: 'demo.txt', next: nextMap[i] };
      return { state: 'free', label: 'FREE', next: '-1' };
    },
    chain: [5, 9, 2, 7],
    highlightBlock: 7,
  },
  {
    title: '6. Delete & Release Blocks',
    dir: 'Deleted "demo.txt" | Released Blocks: 5, 9, 2, 7 | Free: 10/12',
    caption: 'Step 6 (Deleting File): C walks the linked list, resets each block (is_allocated = 0, next = NULL), and returns 4 blocks to the free pool.',
    activeLines: [10, 11],
    blocks: (i) => {
      if (i === 1 || i === 4) return { state: 'allocated', label: 'sys.log', next: i === 1 ? '4' : 'NULL' };
      if ([5, 9, 2, 7].includes(i)) return { state: 'freed', label: 'RELEASED', next: '-1' };
      return { state: 'free', label: 'FREE', next: '-1' };
    },
    chain: [],
    highlightBlock: -1,
  },
];

let algoCurrentStep = 0;
let algoTimer = null;

function renderAlgoStep(stepIdx) {
  algoCurrentStep = Math.max(0, Math.min(ALGO_STEPS.length - 1, stepIdx));
  const step = ALGO_STEPS[algoCurrentStep];

  /* Stepper pills */
  algoStepperEl.innerHTML = ALGO_STEPS.map((s, idx) => {
    const cls = idx === algoCurrentStep ? 'step-pill active' : idx < algoCurrentStep ? 'step-pill done' : 'step-pill';
    return `<button type="button" class="${cls}" data-algo-step="${idx}">${escapeHtml(s.title)}</button>`;
  }).join('');

  algoStepperEl.querySelectorAll('[data-algo-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pauseAlgoAnimation();
      renderAlgoStep(Number(btn.dataset.algoStep));
    });
  });

  /* Directory & caption */
  algoDirEntryEl.textContent = step.dir;
  algoStepCaptionEl.innerHTML = escapeHtml(step.caption);
  algoStepBadgeEl.textContent = `Step ${algoCurrentStep} / ${ALGO_STEPS.length - 1}`;

  /* Pseudocode highlight */
  algoPseudocodeEl.innerHTML = ALGO_CODE_LINES.map((line, i) => {
    const isActive = step.activeLines.includes(i);
    return `<span class="code-line ${isActive ? 'active-line' : ''}">${escapeHtml(line)}</span>`;
  }).join('');

  /* 12-block mini grid */
  algoBlocksGridEl.innerHTML = '';
  for (let i = 0; i < 12; i++) {
    const info = step.blocks(i);
    const el = document.createElement('div');
    el.className = `algo-block ${info.state}`;
    el.dataset.blockId = String(i);
    el.innerHTML = `
      <div class="ab-id">B${i}</div>
      <div class="ab-state">${escapeHtml(info.label)}</div>
      <div class="ab-ptr">→ ${escapeHtml(info.next)}</div>
    `;
    algoBlocksGridEl.appendChild(el);
  }

  requestAnimationFrame(() => {
    drawLinkArrows(step.chain, algoBlocksGridEl, algoSvgOverlayEl, algoDiskWrapEl, 'algo');
  });

  algoPrevBtn.disabled = algoCurrentStep === 0;
  algoNextBtn.disabled = algoCurrentStep === ALGO_STEPS.length - 1;
}

function playAlgoAnimation() {
  if (algoTimer) return;
  if (algoCurrentStep >= ALGO_STEPS.length - 1) {
    renderAlgoStep(0);
  }
  algoPlayBtn.disabled = true;
  algoPauseBtn.disabled = false;
  algoTimer = setInterval(() => {
    if (algoCurrentStep < ALGO_STEPS.length - 1) {
      renderAlgoStep(algoCurrentStep + 1);
    } else {
      pauseAlgoAnimation();
    }
  }, 1900);
}

function pauseAlgoAnimation() {
  if (algoTimer) {
    clearInterval(algoTimer);
    algoTimer = null;
  }
  algoPlayBtn.disabled = false;
  algoPauseBtn.disabled = true;
}

algoPlayBtn.addEventListener('click', playAlgoAnimation);
algoPauseBtn.addEventListener('click', pauseAlgoAnimation);
algoPrevBtn.addEventListener('click', () => {
  pauseAlgoAnimation();
  renderAlgoStep(algoCurrentStep - 1);
});
algoNextBtn.addEventListener('click', () => {
  pauseAlgoAnimation();
  renderAlgoStep(algoCurrentStep + 1);
});
algoResetBtn.addEventListener('click', () => {
  pauseAlgoAnimation();
  renderAlgoStep(0);
});

/* ============================================================================
 * Bootstrap
 * ============================================================================ */
(async function initApp() {
  renderAlgoStep(0);
  const healthy = await checkEngineHealth();
  if (healthy) {
    await loadDiskState(false);
  }
})();
