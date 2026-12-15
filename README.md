# Linked File Allocation Simulator

**Operating Systems Mini-Project — Team 34**  
**Title:** Linked File Allocation Strategy  
**Programming Language:** C (C11)  
**Backend Bridge:** Node.js + Express  
**Frontend:** HTML5, CSS3, Vanilla JavaScript  
**Target Operating System:** Ubuntu Linux  

---

## 1. Project Abstract

In an Operating System, file allocation methods determine how files are mapped onto physical disk blocks. **Linked File Allocation** represents each file as a singly linked list of disk blocks scattered anywhere on the storage medium. Instead of requiring contiguous free space, each block holds a pointer to the next block in the file, and the final block points to `NULL` (`-1`).

This project implements a **real C Linked File Allocation engine** using `struct`, dynamic arrays, and C pointers, paired with a **Node.js + Express REST bridge** and a **modern dark-glassmorphism web simulator** for interactive visualization, testing, and demonstration.

---

## 2. Folder Structure

```text
linked-file-allocation/
├── frontend/
│   ├── index.html             # Complete 8-section interactive UI
│   ├── style.css              # Dark navy glassmorphism theme & SVG animations
│   ├── script.js              # REST API integration, SVG arrows & algorithm demo
│   └── assets/
│       └── logo.svg           # Custom vector logo
├── backend/
│   ├── server.js              # Express REST API bridging HTTP calls to C binary
│   └── package.json           # Node.js dependencies & scripts
├── c-program/
│   ├── linked_allocation.h    # Structures, constants & function prototypes
│   ├── linked_allocation.c    # Core C implementation (CLI + JSON mode)
│   └── Makefile               # GCC build automation for Ubuntu Linux
├── screenshots/
│   └── README.md              # Checklist of screenshots for report submission
└── README.md                  # Complete setup, documentation, tests & viva Q&A
```

---

## 3. System Architecture & Communication Flow

1. **User / Browser (`frontend/`)**:
   - The user interacts with Dashboard, Create File, Search File, Delete File, and Reset Disk forms.
   - `script.js` sends `fetch()` HTTP requests (`GET`, `POST`, `DELETE`) to `/api/...`.
2. **Node.js + Express Bridge (`backend/server.js`)**:
   - Validates incoming request payloads and queues operations sequentially via an async mutex (`commandQueue`) to prevent concurrent file race conditions.
   - Uses Node's `child_process.execFile()` to execute the compiled C binary (`./linked_allocation --state backend/data/disk_state.bin --json <command> ...`).
3. **Compiled C Engine (`c-program/linked_allocation`)**:
   - Loads persisted `DiskSystem` binary state from `disk_state.bin` (or initializes a fresh 32-block disk on first run).
   - Reconstructs in-memory C pointers (`DiskBlock *next`, `FileEntry *head`) via `rebuild_pointers()`.
   - Executes the actual linked-allocation algorithm (`create_file`, `search_file`, `delete_file`, `init_disk`).
   - Saves updated state back to `disk_state.bin` and prints structured JSON to `stdout`.
4. **Live UI Update**:
   - Express returns the C program's JSON response (plus C execution timing metadata) to the frontend, which updates the KPI cards, disk block grid, animated SVG pointer arrows, and files table.

---

## 4. Ubuntu Linux Installation & Execution Instructions

### Step 1: Install GCC, Make, Node.js, and npm on Ubuntu

```bash
sudo apt update
sudo apt install -y build-essential gcc make curl
curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash -
sudo apt install -y nodejs
```

Verify installations:

```bash
gcc --version
node --version
npm --version
```

### Step 2: Compile the C Program Using GCC

Navigate to the project root `linked-file-allocation/`:

```bash
cd c-program
gcc -Wall -Wextra -std=c11 -O2 linked_allocation.c -o linked_allocation
# Or simply:
make
cd ..
```

*(Optional standalone C terminal demo)*:

```bash
./c-program/linked_allocation
```

### Step 3: Install Backend Dependencies & Start Express Server

```bash
cd backend
npm install
npm start
```

You should see:
- `Server URL : http://localhost:3000`
- `Binary Status : COMPILED & READY`

### Step 4: Launch the Frontend

Open your web browser on Ubuntu and visit:

```text
http://localhost:3000
```

Express automatically serves `frontend/index.html`, `style.css`, `script.js`, and all `/api/*` endpoints from the same origin.

---

## 5. REST API Endpoints Reference

| Method | Endpoint | Purpose | C Command Invoked |
|---|---|---|---|
| `GET` | `/api/health` | Check Express & C binary readiness | — |
| `GET` | `/api/disk` | Fetch disk stats, blocks & files | `--json status` |
| `GET` | `/api/files` | List all active files | `--json list` |
| `POST` | `/api/files` | Create & allocate linked file | `--json create <name> <blocks> [mode]` |
| `GET` | `/api/files/:name` | Search file & trace linked blocks | `--json search <name>` |
| `DELETE` | `/api/files/:name` | Delete file & free linked blocks | `--json delete <name>` |
| `POST` | `/api/disk/reset` | Re-initialize disk (8–64 blocks) | `--json init <totalBlocks>` |

---

## 6. Sample Input & Output

### Standalone C Terminal Mode (`./linked_allocation`)

```text
Enter total disk blocks (8 - 64, default 32): 16

Choose an option: 1
Enter file name: kernel.bin
Enter number of blocks required: 4
Allocation mode (0 = Random Non-Contiguous, 1 = First-Available): 0
SUCCESS: File 'kernel.bin' created. Sequence: Block 5 -> Block 9 -> Block 2 -> Block 7 -> NULL

Choose an option: 3
Enter file name to search: kernel.bin
FOUND: 'kernel.bin' | Start Block: 5 | Blocks: 4 | Chain: Block 5 -> Block 9 -> Block 2 -> Block 7 -> NULL

Choose an option: 4
Enter file name to delete: kernel.bin
DELETED: File 'kernel.bin' removed. Released blocks: 5, 9, 2, 7
```

---

## 7. Test Cases

| TC ID | Scenario | Input | Expected Result |
|---|---|---|---|
| **TC-01** | Valid file creation | `name: "os_lab.c"`, `blocks: 4`, `mode: random` | File created; 4 distinct free blocks linked (`b0 -> b1 -> b2 -> b3 -> NULL`); `usedBlocks += 4`, `freeBlocks -= 4`. |
| **TC-02** | Duplicate file name | `name: "os_lab.c"`, `blocks: 2` | Rejected gracefully with HTTP `409` and `"A file with this name already exists."`; disk untouched. |
| **TC-03** | Insufficient disk space (Disk Full) | Free blocks = `3`, request `blocks: 6` | Rejected gracefully with HTTP `400` and `"Insufficient disk space: requested 6 blocks, only 3 free."` |
| **TC-04** | Invalid block count / empty name | `name: ""` or `blocks: 0` or `-3` | Rejected with validation error; no C state corruption. |
| **TC-05** | Search existing file | `search "os_lab.c"` | Returns `FOUND`, start block, full sequence; highlights blocks and animates SVG arrows on UI. |
| **TC-06** | Search non-existent file | `search "ghost.txt"` | Returns HTTP `404` (`NOT FOUND`) without crashing. |
| **TC-07** | Delete file & reuse freed blocks | `delete "os_lab.c"` then create `"new.txt"` | All 4 blocks return to `FREE` (`next = -1`), `fileCount` decrements, freed blocks are reusable by `"new.txt"`. |
| **TC-08** | Exact fill to 100% utilization | Create files totaling `32` blocks on 32-block disk | `freeBlocks = 0`, `utilization = 100.0%`; subsequent 1-block create fails gracefully. |

---

## 8. Important Operating Systems Viva Questions & Answers

1. **What is Linked File Allocation?**  
   Each file is stored as a linked list of disk blocks that do not need to be contiguous. Every block stores a pointer to the next block, and the last block stores `NULL` (`-1`).
2. **Does Linked Allocation suffer from external fragmentation?**  
   No. Any free block anywhere on the disk can be allocated to any file.
3. **What is internal fragmentation in Linked Allocation?**  
   Only the final block of a file may have unused bytes if the file size is not an exact multiple of the block size.
4. **Why is random (direct) access inefficient in Linked Allocation?**  
   To reach the $k$-th block of a file, the OS must sequentially follow $k$ pointers starting from the directory's `start` block, giving $O(n)$ seek complexity.
5. **What information does the directory entry store in Linked Allocation?**  
   It stores the file name, a pointer to the **first block (`start`)**, and optionally a pointer to the **last block (`end`)** for fast appending.
6. **What happens if a pointer inside one block gets corrupted?**  
   The remainder of the file's block chain becomes unreachable (or could link into another block/free list). Doubly-linked lists or a File Allocation Table (FAT) mitigate this.
7. **How does FAT (File Allocation Table) improve Linked Allocation?**  
   FAT moves all next-block pointers out of the data blocks into a dedicated cached table in memory, allowing faster random-access traversal without reading intermediate disk blocks.
8. **Compare Linked Allocation vs Contiguous Allocation.**  
   Contiguous allocation supports $O(1)$ direct access and fast sequential reads, but suffers from external fragmentation and rigid file growth. Linked allocation eliminates external fragmentation and allows easy growth, at the cost of pointer overhead and $O(n)$ random access.
