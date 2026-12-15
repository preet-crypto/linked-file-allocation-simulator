#include "linked_allocation.h"
#include <ctype.h>

/* ============================================================================
 * Linked File Allocation Strategy - Core C Implementation
 * Team Number : 34
 * Subject     : Operating Systems
 * Platform    : Ubuntu Linux (GCC / C11)
 * ============================================================================ */

/* Helper: Print a JSON-escaped string safely to stdout */
static void print_json_escaped(const char *str) {
    putchar('"');
    if (str != NULL) {
        for (const char *p = str; *p != '\0'; p++) {
            unsigned char c = (unsigned char)*p;
            switch (c) {
                case '"':  fputs("\\\"", stdout); break;
                case '\\': fputs("\\\\", stdout); break;
                case '\b': fputs("\\b", stdout);  break;
                case '\f': fputs("\\f", stdout);  break;
                case '\n': fputs("\\n", stdout);  break;
                case '\r': fputs("\\r", stdout);  break;
                case '\t': fputs("\\t", stdout);  break;
                default:
                    if (c < 0x20) {
                        printf("\\u%04x", c);
                    } else {
                        putchar(c);
                    }
                    break;
            }
        }
    }
    putchar('"');
}

/* Helper: Seed PRNG cleanly across rapid CLI calls */
static void seed_prng(const DiskSystem *disk) {
    unsigned int seed = (unsigned int)time(NULL);
    seed ^= (unsigned int)(clock() * 2654435761U);
    if (disk != NULL) {
        seed ^= (unsigned int)(disk->used_blocks * 131 + disk->file_count * 17 + disk->total_blocks);
    }
    srand(seed);
}

/* 1. Initialize disk blocks dynamically */
int init_disk(DiskSystem *disk, int total_blocks) {
    if (disk == NULL || total_blocks < MIN_DISK_BLOCKS || total_blocks > MAX_DISK_BLOCKS) {
        return OP_ERR_INVALID_INPUT;
    }

    /* Release any previously allocated block array */
    if (disk->blocks != NULL) {
        free(disk->blocks);
        disk->blocks = NULL;
    }

    disk->blocks = (DiskBlock *)calloc((size_t)total_blocks, sizeof(DiskBlock));
    if (disk->blocks == NULL) {
        return OP_ERR_MEMORY;
    }

    disk->total_blocks = total_blocks;
    disk->used_blocks = 0;
    disk->free_blocks = total_blocks;
    disk->file_count = 0;

    for (int i = 0; i < total_blocks; i++) {
        disk->blocks[i].block_id = i;
        disk->blocks[i].is_allocated = 0;
        disk->blocks[i].file_name[0] = '\0';
        disk->blocks[i].next_block = NULL_BLOCK;
        disk->blocks[i].next = NULL;
    }

    for (int i = 0; i < MAX_FILES; i++) {
        disk->files[i].name[0] = '\0';
        disk->files[i].start_block = NULL_BLOCK;
        disk->files[i].end_block = NULL_BLOCK;
        disk->files[i].block_count = 0;
        disk->files[i].is_active = 0;
        disk->files[i].head = NULL;
    }

    return OP_SUCCESS;
}

/* Free dynamically allocated disk memory */
void free_disk(DiskSystem *disk) {
    if (disk == NULL) {
        return;
    }
    if (disk->blocks != NULL) {
        free(disk->blocks);
        disk->blocks = NULL;
    }
    disk->total_blocks = 0;
    disk->used_blocks = 0;
    disk->free_blocks = 0;
    disk->file_count = 0;
}

/* Reconstruct C struct pointers from persisted block indices */
void rebuild_pointers(DiskSystem *disk) {
    if (disk == NULL || disk->blocks == NULL) {
        return;
    }

    for (int i = 0; i < disk->total_blocks; i++) {
        int next_idx = disk->blocks[i].next_block;
        if (next_idx >= 0 && next_idx < disk->total_blocks) {
            disk->blocks[i].next = &disk->blocks[next_idx];
        } else {
            disk->blocks[i].next_block = NULL_BLOCK;
            disk->blocks[i].next = NULL;
        }
    }

    for (int i = 0; i < MAX_FILES; i++) {
        if (disk->files[i].is_active) {
            int start = disk->files[i].start_block;
            if (start >= 0 && start < disk->total_blocks) {
                disk->files[i].head = &disk->blocks[start];
            } else {
                disk->files[i].head = NULL;
            }
        } else {
            disk->files[i].head = NULL;
        }
    }
}

/* Validate file name format */
int is_valid_filename(const char *name) {
    if (name == NULL) {
        return 0;
    }
    size_t len = strlen(name);
    if (len == 0 || len >= MAX_FILENAME_LEN) {
        return 0;
    }
    if (isspace((unsigned char)name[0]) || isspace((unsigned char)name[len - 1])) {
        return 0;
    }
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)name[i];
        if (c < 0x20 || c == 0x7F || c == '/' || c == '\\' || c == '"' || c == '\'') {
            return 0;
        }
    }
    return 1;
}

/* Find active file index in directory table, or -1 if not found */
int find_file_index(const DiskSystem *disk, const char *name) {
    if (disk == NULL || name == NULL) {
        return -1;
    }
    for (int i = 0; i < MAX_FILES; i++) {
        if (disk->files[i].is_active && strcmp(disk->files[i].name, name) == 0) {
            return i;
        }
    }
    return -1;
}

/* Traverse linked blocks of a FileEntry using C pointers */
static int extract_file_sequence(const FileEntry *entry, int *out_seq, int max_len) {
    if (entry == NULL || !entry->is_active || entry->head == NULL || out_seq == NULL) {
        return 0;
    }

    int count = 0;
    const DiskBlock *curr = entry->head;
    while (curr != NULL && count < max_len) {
        out_seq[count++] = curr->block_id;
        curr = curr->next;
    }
    return count;
}

/* 2 & 3 & 4. Create file, select free blocks, and link them using pointers */
OpStatus create_file(DiskSystem *disk, const char *name, int num_blocks,
                     AllocMode mode, int *out_sequence, int *out_len) {
    if (disk == NULL || disk->blocks == NULL || !is_valid_filename(name) || num_blocks <= 0) {
        return OP_ERR_INVALID_INPUT;
    }

    if (find_file_index(disk, name) != -1) {
        return OP_ERR_DUPLICATE_FILE;
    }

    if (num_blocks > disk->free_blocks) {
        return OP_ERR_INSUFFICIENT_BLOCKS;
    }

    /* Locate a free slot in the file directory table */
    int file_slot = -1;
    for (int i = 0; i < MAX_FILES; i++) {
        if (!disk->files[i].is_active) {
            file_slot = i;
            break;
        }
    }
    if (file_slot == -1) {
        return OP_ERR_MAX_FILES_REACHED;
    }

    /* Gather all currently available free block indices */
    int free_indices[MAX_DISK_BLOCKS];
    int free_count = 0;
    for (int i = 0; i < disk->total_blocks; i++) {
        if (!disk->blocks[i].is_allocated) {
            free_indices[free_count++] = i;
        }
    }

    if (free_count < num_blocks) {
        return OP_ERR_INSUFFICIENT_BLOCKS;
    }

    /* Fisher-Yates shuffle for scattered non-contiguous allocation */
    if (mode == ALLOC_RANDOM) {
        seed_prng(disk);
        for (int i = free_count - 1; i > 0; i--) {
            int j = rand() % (i + 1);
            int temp = free_indices[i];
            free_indices[i] = free_indices[j];
            free_indices[j] = temp;
        }
    }

    /* Link the chosen blocks sequentially using DiskBlock pointers */
    DiskBlock *prev_block = NULL;
    DiskBlock *first_block = NULL;
    DiskBlock *last_block = NULL;

    for (int i = 0; i < num_blocks; i++) {
        int idx = free_indices[i];
        DiskBlock *curr = &disk->blocks[idx];

        curr->is_allocated = 1;
        snprintf(curr->file_name, MAX_FILENAME_LEN, "%s", name);
        curr->next_block = NULL_BLOCK;
        curr->next = NULL;

        if (first_block == NULL) {
            first_block = curr;
        }
        if (prev_block != NULL) {
            prev_block->next_block = curr->block_id;
            prev_block->next = curr;
        }

        prev_block = curr;
        last_block = curr;

        if (out_sequence != NULL) {
            out_sequence[i] = idx;
        }
    }

    if (out_len != NULL) {
        *out_len = num_blocks;
    }

    /* Register the new file entry in the directory */
    FileEntry *entry = &disk->files[file_slot];
    snprintf(entry->name, MAX_FILENAME_LEN, "%s", name);
    entry->start_block = first_block->block_id;
    entry->end_block = last_block->block_id;
    entry->block_count = num_blocks;
    entry->is_active = 1;
    entry->head = first_block;

    disk->used_blocks += num_blocks;
    disk->free_blocks -= num_blocks;
    disk->file_count += 1;

    return OP_SUCCESS;
}

/* 6. Search for a file and retrieve its linked block chain */
OpStatus search_file(const DiskSystem *disk, const char *name,
                     FileEntry *out_entry, int *out_sequence, int *out_len) {
    if (disk == NULL || disk->blocks == NULL || !is_valid_filename(name)) {
        return OP_ERR_INVALID_INPUT;
    }

    int idx = find_file_index(disk, name);
    if (idx == -1) {
        if (out_len != NULL) {
            *out_len = 0;
        }
        return OP_ERR_FILE_NOT_FOUND;
    }

    const FileEntry *entry = &disk->files[idx];
    if (out_entry != NULL) {
        *out_entry = *entry;
    }
    if (out_sequence != NULL && out_len != NULL) {
        *out_len = extract_file_sequence(entry, out_sequence, disk->total_blocks);
    }

    return OP_SUCCESS;
}

/* 7. Delete a file and release all linked blocks back to free pool */
OpStatus delete_file(DiskSystem *disk, const char *name,
                     int *out_freed_sequence, int *out_len) {
    if (disk == NULL || disk->blocks == NULL || !is_valid_filename(name)) {
        return OP_ERR_INVALID_INPUT;
    }

    int idx = find_file_index(disk, name);
    if (idx == -1) {
        return OP_ERR_FILE_NOT_FOUND;
    }

    FileEntry *entry = &disk->files[idx];
    DiskBlock *curr = entry->head;
    int released_count = 0;

    /* Traverse the linked list using pointers and reset each block */
    while (curr != NULL && released_count < disk->total_blocks) {
        DiskBlock *next_node = curr->next;

        if (out_freed_sequence != NULL) {
            out_freed_sequence[released_count] = curr->block_id;
        }

        curr->is_allocated = 0;
        curr->file_name[0] = '\0';
        curr->next_block = NULL_BLOCK;
        curr->next = NULL;

        released_count++;
        curr = next_node;
    }

    if (out_len != NULL) {
        *out_len = released_count;
    }

    /* Clear directory entry */
    entry->name[0] = '\0';
    entry->start_block = NULL_BLOCK;
    entry->end_block = NULL_BLOCK;
    entry->block_count = 0;
    entry->is_active = 0;
    entry->head = NULL;

    disk->used_blocks -= released_count;
    disk->free_blocks += released_count;
    disk->file_count -= 1;

    return OP_SUCCESS;
}

/* Save DiskSystem state to a binary file for persistence across requests */
OpStatus save_disk_state(const DiskSystem *disk, const char *state_path) {
    if (disk == NULL || disk->blocks == NULL || state_path == NULL) {
        return OP_ERR_INVALID_INPUT;
    }

    FILE *fp = fopen(state_path, "wb");
    if (fp == NULL) {
        return OP_ERR_IO;
    }

    StateHeader header;
    header.magic = STATE_MAGIC;
    header.version = STATE_VERSION;
    header.total_blocks = disk->total_blocks;
    header.used_blocks = disk->used_blocks;
    header.free_blocks = disk->free_blocks;
    header.file_count = disk->file_count;

    if (fwrite(&header, sizeof(StateHeader), 1, fp) != 1 ||
        fwrite(disk->blocks, sizeof(DiskBlock), (size_t)disk->total_blocks, fp) != (size_t)disk->total_blocks ||
        fwrite(disk->files, sizeof(FileEntry), MAX_FILES, fp) != MAX_FILES) {
        fclose(fp);
        return OP_ERR_IO;
    }

    fclose(fp);
    return OP_SUCCESS;
}

/* Load DiskSystem state from a binary file; initializes default disk if missing */
OpStatus load_disk_state(DiskSystem *disk, const char *state_path) {
    if (disk == NULL || state_path == NULL) {
        return OP_ERR_INVALID_INPUT;
    }

    FILE *fp = fopen(state_path, "rb");
    if (fp == NULL) {
        /* First run: create fresh default disk */
        int init_rc = init_disk(disk, DEFAULT_TOTAL_BLOCKS);
        if (init_rc != OP_SUCCESS) {
            return (OpStatus)init_rc;
        }
        return save_disk_state(disk, state_path);
    }

    StateHeader header;
    if (fread(&header, sizeof(StateHeader), 1, fp) != 1 ||
        header.magic != STATE_MAGIC ||
        header.version != STATE_VERSION ||
        header.total_blocks < MIN_DISK_BLOCKS ||
        header.total_blocks > MAX_DISK_BLOCKS) {
        fclose(fp);
        return OP_ERR_IO;
    }

    int init_rc = init_disk(disk, header.total_blocks);
    if (init_rc != OP_SUCCESS) {
        fclose(fp);
        return (OpStatus)init_rc;
    }

    if (fread(disk->blocks, sizeof(DiskBlock), (size_t)header.total_blocks, fp) != (size_t)header.total_blocks ||
        fread(disk->files, sizeof(FileEntry), MAX_FILES, fp) != MAX_FILES) {
        fclose(fp);
        free_disk(disk);
        return OP_ERR_IO;
    }

    fclose(fp);

    disk->total_blocks = header.total_blocks;
    disk->used_blocks = header.used_blocks;
    disk->free_blocks = header.free_blocks;
    disk->file_count = header.file_count;

    /* Rebind in-memory C pointers after loading from binary storage */
    rebuild_pointers(disk);
    return OP_SUCCESS;
}

/* 5. Display all active files in formatted terminal table */
void display_files(const DiskSystem *disk) {
    if (disk == NULL) {
        return;
    }

    printf("\n================================================================================\n");
    printf("                          LINKED FILE DIRECTORY TABLE                           \n");
    printf("================================================================================\n");
    if (disk->file_count == 0) {
        printf("  No files currently allocated on disk.\n");
        printf("================================================================================\n");
        return;
    }

    printf("%-20s %-10s %-10s %-10s %s\n",
           "File Name", "Start", "End", "Blocks", "Linked Block Sequence");
    printf("--------------------------------------------------------------------------------\n");

    int seq[MAX_DISK_BLOCKS];
    for (int i = 0; i < MAX_FILES; i++) {
        if (disk->files[i].is_active) {
            int len = extract_file_sequence(&disk->files[i], seq, disk->total_blocks);
            printf("%-20s %-10d %-10d %-10d ",
                   disk->files[i].name,
                   disk->files[i].start_block,
                   disk->files[i].end_block,
                   disk->files[i].block_count);

            for (int j = 0; j < len; j++) {
                printf("Block %d -> ", seq[j]);
            }
            printf("NULL\n");
        }
    }
    printf("================================================================================\n");
}

/* 8. Display disk summary and block map in terminal */
void display_disk_status(const DiskSystem *disk) {
    if (disk == NULL || disk->blocks == NULL) {
        return;
    }

    double util = disk->total_blocks > 0
                  ? ((double)disk->used_blocks / (double)disk->total_blocks) * 100.0
                  : 0.0;

    printf("\n================================================================================\n");
    printf("                         DISK STATUS & BLOCK ALLOCATION MAP                     \n");
    printf("================================================================================\n");
    printf("  Total Blocks : %d | Used : %d | Free : %d | Files : %d | Utilization : %.1f%%\n",
           disk->total_blocks, disk->used_blocks, disk->free_blocks, disk->file_count, util);
    printf("--------------------------------------------------------------------------------\n");

    for (int i = 0; i < disk->total_blocks; i++) {
        const DiskBlock *b = &disk->blocks[i];
        if (b->is_allocated) {
            if (b->next_block == NULL_BLOCK) {
                printf("  [B%-2d: %-12s -> NULL ]", b->block_id, b->file_name);
            } else {
                printf("  [B%-2d: %-12s -> B%-2d  ]", b->block_id, b->file_name, b->next_block);
            }
        } else {
            printf("  [B%-2d: FREE              ]", b->block_id);
        }
        if ((i + 1) % 3 == 0 || i == disk->total_blocks - 1) {
            printf("\n");
        }
    }
    printf("================================================================================\n");
}

/* Internal JSON emitter: pretty-printed (single_line=0) or NDJSON (single_line=1) */
static void print_json_internal(const DiskSystem *disk, int success, const char *message,
                                const char *action, const FileEntry *highlight_file,
                                const int *sequence, int seq_len, int single_line) {
    const char *nl = single_line ? "" : "\n";
    const char *ind1 = single_line ? "" : "  ";
    const char *ind2 = single_line ? "" : "    ";

    double util = (disk != NULL && disk->total_blocks > 0)
                  ? ((double)disk->used_blocks / (double)disk->total_blocks) * 100.0
                  : 0.0;

    printf("{%s", nl);
    printf("%s\"success\": %s,%s", ind1, success ? "true" : "false", nl);
    printf("%s\"action\": ", ind1);
    print_json_escaped(action != NULL ? action : "status");
    printf(",%s", nl);
    printf("%s\"message\": ", ind1);
    print_json_escaped(message != NULL ? message : "");
    printf(",%s", nl);

    if (disk != NULL && disk->blocks != NULL) {
        printf("%s\"disk\": {%s", ind1, nl);
        printf("%s\"totalBlocks\": %d,%s", ind2, disk->total_blocks, nl);
        printf("%s\"usedBlocks\": %d,%s", ind2, disk->used_blocks, nl);
        printf("%s\"freeBlocks\": %d,%s", ind2, disk->free_blocks, nl);
        printf("%s\"fileCount\": %d,%s", ind2, disk->file_count, nl);
        printf("%s\"utilization\": %.2f%s", ind2, util, nl);
        printf("%s},%s", ind1, nl);

        printf("%s\"blocks\": [%s", ind1, nl);
        for (int i = 0; i < disk->total_blocks; i++) {
            const DiskBlock *b = &disk->blocks[i];
            printf("%s{\"blockId\": %d, \"isAllocated\": %s, \"fileName\": ",
                   ind2, b->block_id, b->is_allocated ? "true" : "false");
            print_json_escaped(b->is_allocated ? b->file_name : "");
            printf(", \"nextBlock\": %d}%s%s",
                   b->next_block, (i < disk->total_blocks - 1) ? "," : "", nl);
        }
        printf("%s],%s", ind1, nl);

        printf("%s\"files\": [%s", ind1, nl);
        int printed_files = 0;
        int file_seq[MAX_DISK_BLOCKS];
        for (int i = 0; i < MAX_FILES; i++) {
            if (disk->files[i].is_active) {
                if (printed_files > 0) {
                    printf(",%s", nl);
                }
                int len = extract_file_sequence(&disk->files[i], file_seq, disk->total_blocks);
                printf("%s{\"name\": ", ind2);
                print_json_escaped(disk->files[i].name);
                printf(", \"startBlock\": %d, \"endBlock\": %d, \"blockCount\": %d, \"status\": \"Allocated\", \"sequence\": [",
                       disk->files[i].start_block,
                       disk->files[i].end_block,
                       disk->files[i].block_count);
                for (int j = 0; j < len; j++) {
                    printf("%d%s", file_seq[j], (j < len - 1) ? ", " : "");
                }
                printf("]}");
                printed_files++;
            }
        }
        printf("%s%s],%s", nl, ind1, nl);
    } else {
        printf("%s\"disk\": null,%s%s\"blocks\": [],%s%s\"files\": [],%s",
               ind1, nl, ind1, nl, ind1, nl);
    }

    printf("%s\"highlight\": ", ind1);
    if (highlight_file != NULL && sequence != NULL && seq_len > 0) {
        printf("{\"found\": true, \"name\": ");
        print_json_escaped(highlight_file->name);
        printf(", \"startBlock\": %d, \"endBlock\": %d, \"blockCount\": %d, \"sequence\": [",
               highlight_file->start_block,
               highlight_file->end_block,
               highlight_file->block_count);
        for (int i = 0; i < seq_len; i++) {
            printf("%d%s", sequence[i], (i < seq_len - 1) ? ", " : "");
        }
        printf("]}%s", nl);
    } else if (sequence != NULL && seq_len > 0) {
        printf("{\"found\": false, \"sequence\": [");
        for (int i = 0; i < seq_len; i++) {
            printf("%d%s", sequence[i], (i < seq_len - 1) ? ", " : "");
        }
        printf("]}%s", nl);
    } else {
        printf("null%s", nl);
    }

    printf("}\n");
    if (single_line) {
        fflush(stdout);
    }
}

/* Emit full DiskSystem state and operation result as JSON for Node.js backend */
void print_json_status(const DiskSystem *disk, int success, const char *message,
                       const char *action, const FileEntry *highlight_file,
                       const int *sequence, int seq_len) {
    print_json_internal(disk, success, message, action, highlight_file, sequence, seq_len, 0);
}

/* Convert OpStatus to readable message */
static const char *status_to_message(OpStatus st) {
    switch (st) {
        case OP_SUCCESS:                 return "Operation completed successfully.";
        case OP_ERR_INVALID_INPUT:       return "Invalid input parameters.";
        case OP_ERR_DUPLICATE_FILE:      return "A file with this name already exists.";
        case OP_ERR_INSUFFICIENT_BLOCKS: return "Insufficient free disk blocks available.";
        case OP_ERR_MAX_FILES_REACHED:   return "Maximum file directory limit reached.";
        case OP_ERR_FILE_NOT_FOUND:      return "File not found in directory.";
        case OP_ERR_MEMORY:              return "Memory allocation failure.";
        case OP_ERR_IO:                  return "Disk state I/O error.";
        default:                         return "Unknown error.";
    }
}

/* Interactive console menu for standalone C execution */
static void run_interactive_mode(void) {
    DiskSystem disk;
    memset(&disk, 0, sizeof(DiskSystem));
    int total_blocks = DEFAULT_TOTAL_BLOCKS;

    printf("============================================================\n");
    printf("   Linked File Allocation Simulator (C Program - Team 34)   \n");
    printf("============================================================\n");
    printf("Enter total disk blocks (%d - %d, default %d): ",
           MIN_DISK_BLOCKS, MAX_DISK_BLOCKS, DEFAULT_TOTAL_BLOCKS);

    char line[128];
    if (fgets(line, sizeof(line), stdin) != NULL) {
        int val = atoi(line);
        if (val >= MIN_DISK_BLOCKS && val <= MAX_DISK_BLOCKS) {
            total_blocks = val;
        }
    }

    if (init_disk(&disk, total_blocks) != OP_SUCCESS) {
        fprintf(stderr, "Failed to initialize disk.\n");
        return;
    }

    int running = 1;
    while (running) {
        printf("\n--- Menu ---\n");
        printf("1. Create File\n");
        printf("2. Display All Files\n");
        printf("3. Search File\n");
        printf("4. Delete File\n");
        printf("5. Display Disk Status\n");
        printf("6. Reset Disk\n");
        printf("0. Exit\n");
        printf("Choose an option: ");

        if (fgets(line, sizeof(line), stdin) == NULL) {
            break;
        }
        int choice = atoi(line);

        if (choice == 1) {
            char name[MAX_FILENAME_LEN];
            int blocks_req = 0;
            int mode_choice = 0;

            printf("Enter file name: ");
            if (fgets(name, sizeof(name), stdin) == NULL) continue;
            name[strcspn(name, "\r\n")] = '\0';

            printf("Enter number of blocks required: ");
            if (fgets(line, sizeof(line), stdin) == NULL) continue;
            blocks_req = atoi(line);

            printf("Allocation mode (0 = Random Non-Contiguous, 1 = First-Available): ");
            if (fgets(line, sizeof(line), stdin) != NULL) {
                mode_choice = atoi(line);
            }

            int seq[MAX_DISK_BLOCKS];
            int seq_len = 0;
            OpStatus st = create_file(&disk, name, blocks_req,
                                      mode_choice == 1 ? ALLOC_SEQUENTIAL : ALLOC_RANDOM,
                                      seq, &seq_len);
            if (st == OP_SUCCESS) {
                printf("SUCCESS: File '%s' created. Sequence: ", name);
                for (int i = 0; i < seq_len; i++) {
                    printf("Block %d -> ", seq[i]);
                }
                printf("NULL\n");
            } else {
                printf("ERROR: %s\n", status_to_message(st));
            }
        } else if (choice == 2) {
            display_files(&disk);
        } else if (choice == 3) {
            char name[MAX_FILENAME_LEN];
            printf("Enter file name to search: ");
            if (fgets(name, sizeof(name), stdin) == NULL) continue;
            name[strcspn(name, "\r\n")] = '\0';

            FileEntry found;
            int seq[MAX_DISK_BLOCKS];
            int seq_len = 0;
            OpStatus st = search_file(&disk, name, &found, seq, &seq_len);
            if (st == OP_SUCCESS) {
                printf("FOUND: '%s' | Start Block: %d | Blocks: %d | Chain: ",
                       found.name, found.start_block, found.block_count);
                for (int i = 0; i < seq_len; i++) {
                    printf("Block %d -> ", seq[i]);
                }
                printf("NULL\n");
            } else {
                printf("NOT FOUND: %s\n", status_to_message(st));
            }
        } else if (choice == 4) {
            char name[MAX_FILENAME_LEN];
            printf("Enter file name to delete: ");
            if (fgets(name, sizeof(name), stdin) == NULL) continue;
            name[strcspn(name, "\r\n")] = '\0';

            int seq[MAX_DISK_BLOCKS];
            int seq_len = 0;
            OpStatus st = delete_file(&disk, name, seq, &seq_len);
            if (st == OP_SUCCESS) {
                printf("DELETED: File '%s' removed. Released blocks: ", name);
                for (int i = 0; i < seq_len; i++) {
                    printf("%d%s", seq[i], (i < seq_len - 1) ? ", " : "\n");
                }
            } else {
                printf("ERROR: %s\n", status_to_message(st));
            }
        } else if (choice == 5) {
            display_disk_status(&disk);
        } else if (choice == 6) {
            init_disk(&disk, disk.total_blocks);
            printf("Disk re-initialized (%d free blocks).\n", disk.total_blocks);
        } else if (choice == 0) {
            running = 0;
        } else {
            printf("Invalid choice.\n");
        }
    }

    free_disk(&disk);
    printf("Exiting Linked File Allocation Simulator.\n");
}

/* Execute a single command on an already-loaded DiskSystem and emit JSON */
static int execute_disk_command(DiskSystem *disk, const char *state_path,
                                int argc_cmd, char *argv_cmd[], int single_line) {
    if (argc_cmd <= 0 || argv_cmd[0] == NULL) {
        print_json_internal(disk, 0, "Missing CLI command.", "error", NULL, NULL, 0, single_line);
        return 1;
    }

    const char *cmd = argv_cmd[0];

    if (strcmp(cmd, "init") == 0) {
        int blocks = DEFAULT_TOTAL_BLOCKS;
        if (argc_cmd > 1) {
            blocks = atoi(argv_cmd[1]);
        }
        int rc = init_disk(disk, blocks);
        if (rc != OP_SUCCESS) {
            print_json_internal(disk, 0, "Total blocks must be between 8 and 64.", "init", NULL, NULL, 0, single_line);
            return 1;
        }
        if (save_disk_state(disk, state_path) != OP_SUCCESS) {
            print_json_internal(disk, 0, "Failed to persist initialized disk state.", "init", NULL, NULL, 0, single_line);
            return 1;
        }
        char msg[128];
        snprintf(msg, sizeof(msg), "Disk initialized with %d free blocks.", disk->total_blocks);
        print_json_internal(disk, 1, msg, "init", NULL, NULL, 0, single_line);
        return 0;
    }

    if (strcmp(cmd, "status") == 0 || strcmp(cmd, "list") == 0) {
        print_json_internal(disk, 1, "Disk state loaded from C engine.", cmd, NULL, NULL, 0, single_line);
        return 0;
    }

    if (strcmp(cmd, "create") == 0) {
        if (argc_cmd < 3) {
            print_json_internal(disk, 0, "Usage: create <file_name> <num_blocks> [random|sequential]",
                                "create", NULL, NULL, 0, single_line);
            return 1;
        }

        const char *name = argv_cmd[1];
        int num_blocks = atoi(argv_cmd[2]);
        AllocMode mode = ALLOC_RANDOM;
        if (argc_cmd > 3 && strcmp(argv_cmd[3], "sequential") == 0) {
            mode = ALLOC_SEQUENTIAL;
        }

        int seq[MAX_DISK_BLOCKS];
        int seq_len = 0;
        OpStatus st = create_file(disk, name, num_blocks, mode, seq, &seq_len);
        if (st != OP_SUCCESS) {
            char msg[160];
            if (st == OP_ERR_INSUFFICIENT_BLOCKS) {
                snprintf(msg, sizeof(msg),
                         "Insufficient disk space: requested %d blocks, only %d free.",
                         num_blocks, disk->free_blocks);
            } else {
                snprintf(msg, sizeof(msg), "%s", status_to_message(st));
            }
            print_json_internal(disk, 0, msg, "create", NULL, NULL, 0, single_line);
            return 1;
        }

        if (save_disk_state(disk, state_path) != OP_SUCCESS) {
            print_json_internal(disk, 0, "Failed to save updated disk state.", "create", NULL, NULL, 0, single_line);
            return 1;
        }

        int file_idx = find_file_index(disk, name);
        const FileEntry *created = (file_idx != -1) ? &disk->files[file_idx] : NULL;
        char msg[160];
        snprintf(msg, sizeof(msg), "File '%s' allocated across %d linked blocks.", name, num_blocks);
        print_json_internal(disk, 1, msg, "create", created, seq, seq_len, single_line);
        return 0;
    }

    if (strcmp(cmd, "search") == 0) {
        if (argc_cmd < 2) {
            print_json_internal(disk, 0, "Usage: search <file_name>", "search", NULL, NULL, 0, single_line);
            return 1;
        }

        const char *name = argv_cmd[1];
        FileEntry found;
        int seq[MAX_DISK_BLOCKS];
        int seq_len = 0;
        OpStatus st = search_file(disk, name, &found, seq, &seq_len);
        if (st != OP_SUCCESS) {
            char msg[160];
            snprintf(msg, sizeof(msg), "File '%s' does not exist on disk.", name);
            print_json_internal(disk, 0, msg, "search", NULL, NULL, 0, single_line);
            return 1;
        }

        char msg[160];
        snprintf(msg, sizeof(msg), "File '%s' found starting at Block %d (%d blocks).",
                 found.name, found.start_block, found.block_count);
        print_json_internal(disk, 1, msg, "search", &found, seq, seq_len, single_line);
        return 0;
    }

    if (strcmp(cmd, "delete") == 0) {
        if (argc_cmd < 2) {
            print_json_internal(disk, 0, "Usage: delete <file_name>", "delete", NULL, NULL, 0, single_line);
            return 1;
        }

        const char *name = argv_cmd[1];
        int seq[MAX_DISK_BLOCKS];
        int seq_len = 0;
        OpStatus st = delete_file(disk, name, seq, &seq_len);
        if (st != OP_SUCCESS) {
            char msg[160];
            snprintf(msg, sizeof(msg), "Cannot delete: file '%s' was not found.", name);
            print_json_internal(disk, 0, msg, "delete", NULL, NULL, 0, single_line);
            return 1;
        }

        if (save_disk_state(disk, state_path) != OP_SUCCESS) {
            print_json_internal(disk, 0, "Failed to save disk state after deletion.", "delete", NULL, NULL, 0, single_line);
            return 1;
        }

        char msg[160];
        snprintf(msg, sizeof(msg), "File '%s' deleted and %d blocks released.", name, seq_len);
        print_json_internal(disk, 1, msg, "delete", NULL, seq, seq_len, single_line);
        return 0;
    }

    print_json_internal(disk, 0, "Unknown command.", cmd, NULL, NULL, 0, single_line);
    return 1;
}

/* Long-running stdin/stdout NDJSON daemon mode for low-latency Node.js IPC */
static int run_daemon_mode(const char *state_path) {
    DiskSystem disk;
    memset(&disk, 0, sizeof(DiskSystem));

    OpStatus load_st = load_disk_state(&disk, state_path);
    if (load_st != OP_SUCCESS) {
        print_json_internal(NULL, 0, status_to_message(load_st), "boot", NULL, NULL, 0, 1);
        free_disk(&disk);
        return 1;
    }

    char line[512];
    while (fgets(line, sizeof(line), stdin) != NULL) {
        line[strcspn(line, "\r\n")] = '\0';
        if (line[0] == '\0') {
            continue;
        }
        if (strcmp(line, "quit") == 0 || strcmp(line, "exit") == 0) {
            break;
        }

        char *tokens[6] = {0};
        int count = 0;
        char *cursor = line;
        while (count < 6 && cursor != NULL) {
            tokens[count++] = cursor;
            char *tab = strchr(cursor, '\t');
            if (tab != NULL) {
                *tab = '\0';
                cursor = tab + 1;
            } else {
                cursor = NULL;
            }
        }

        execute_disk_command(&disk, state_path, count, tokens, 1);
    }

    free_disk(&disk);
    return 0;
}

/* CLI JSON execution mode invoked by Node.js Express backend */
static int run_cli_json_mode(int argc, char *argv[]) {
    const char *state_path = "disk_state.bin";
    int daemon_mode = 0;
    int idx = 1;

    while (idx < argc) {
        if (strcmp(argv[idx], "--state") == 0 && idx + 1 < argc) {
            state_path = argv[idx + 1];
            idx += 2;
        } else if (strcmp(argv[idx], "--json") == 0) {
            idx += 1;
        } else if (strcmp(argv[idx], "--daemon") == 0) {
            daemon_mode = 1;
            idx += 1;
        } else {
            break;
        }
    }

    if (daemon_mode) {
        return run_daemon_mode(state_path);
    }

    if (idx >= argc) {
        print_json_status(NULL, 0, "Missing CLI command.", "error", NULL, NULL, 0);
        return 1;
    }

    DiskSystem disk;
    memset(&disk, 0, sizeof(DiskSystem));

    if (strcmp(argv[idx], "init") == 0) {
        int rc = execute_disk_command(&disk, state_path, argc - idx, &argv[idx], 0);
        free_disk(&disk);
        return rc;
    }

    OpStatus load_st = load_disk_state(&disk, state_path);
    if (load_st != OP_SUCCESS) {
        print_json_status(NULL, 0, status_to_message(load_st), argv[idx], NULL, NULL, 0);
        free_disk(&disk);
        return 1;
    }

    int rc = execute_disk_command(&disk, state_path, argc - idx, &argv[idx], 0);
    free_disk(&disk);
    return rc;
}

int main(int argc, char *argv[]) {
    if (argc == 2 && (strcmp(argv[1], "--help") == 0 || strcmp(argv[1], "-h") == 0)) {
        printf("Linked File Allocation Simulator (C Program - Team 34)\n");
        printf("Usage:\n");
        printf("  %s                       Run interactive terminal menu\n", argv[0]);
        printf("  %s --interactive         Run interactive terminal menu\n", argv[0]);
        printf("  %s --state <file> --daemon\n", argv[0]);
        printf("  %s --state <file> --json <command> [args...]\n\n", argv[0]);
        printf("JSON Commands:\n");
        printf("  status | list\n");
        printf("  init [total_blocks]\n");
        printf("  create <file_name> <num_blocks> [random|sequential]\n");
        printf("  search <file_name>\n");
        printf("  delete <file_name>\n");
        return 0;
    }
    if (argc == 1 || (argc == 2 && strcmp(argv[1], "--interactive") == 0)) {
        run_interactive_mode();
        return 0;
    }
    return run_cli_json_mode(argc, argv);
}
