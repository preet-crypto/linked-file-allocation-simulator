#ifndef LINKED_ALLOCATION_H
#define LINKED_ALLOCATION_H

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

/* ============================================================================
 * Linked File Allocation Strategy - Header File
 * Team Number : 34
 * Subject     : Operating Systems
 * Platform    : Ubuntu Linux (GCC / C11)
 * ============================================================================ */

#define DEFAULT_TOTAL_BLOCKS 32
#define MIN_DISK_BLOCKS      8
#define MAX_DISK_BLOCKS      64
#define MAX_FILES            64
#define MAX_FILENAME_LEN     48
#define NULL_BLOCK           (-1)
#define STATE_MAGIC          0x4C464133U /* "LFA3" magic header for binary state */
#define STATE_VERSION        1

/* Allocation modes supported by create_file */
typedef enum {
    ALLOC_RANDOM = 0,     /* Non-contiguous random free block selection */
    ALLOC_SEQUENTIAL = 1  /* First-available free blocks (still linked via pointers) */
} AllocMode;

/* Return status codes for C operations */
typedef enum {
    OP_SUCCESS = 0,
    OP_ERR_INVALID_INPUT = 1,
    OP_ERR_DUPLICATE_FILE = 2,
    OP_ERR_INSUFFICIENT_BLOCKS = 3,
    OP_ERR_MAX_FILES_REACHED = 4,
    OP_ERR_FILE_NOT_FOUND = 5,
    OP_ERR_MEMORY = 6,
    OP_ERR_IO = 7
} OpStatus;

/* Represents a single disk block on the simulated storage medium */
typedef struct DiskBlock {
    int block_id;                    /* Zero-based index: 0 .. total_blocks - 1 */
    int is_allocated;                /* 0 = Free, 1 = Allocated */
    char file_name[MAX_FILENAME_LEN];/* Name of the occupying file, or "" */
    int next_block;                  /* Index of next block, or -1 (NULL_BLOCK) */
    struct DiskBlock *next;          /* Pointer to next DiskBlock in linked chain */
} DiskBlock;

/* Directory entry representing a file stored using linked allocation */
typedef struct FileEntry {
    char name[MAX_FILENAME_LEN];     /* Unique file name */
    int start_block;                 /* First block index in the chain */
    int end_block;                   /* Last block index in the chain */
    int block_count;                 /* Total blocks occupied by this file */
    int is_active;                   /* 1 = Active file, 0 = Deleted/unused slot */
    DiskBlock *head;                 /* Pointer to the starting DiskBlock */
} FileEntry;

/* Master disk structure containing dynamic blocks and file directory */
typedef struct DiskSystem {
    int total_blocks;                /* Configured number of disk blocks */
    int used_blocks;                 /* Count of currently allocated blocks */
    int free_blocks;                 /* Count of currently free blocks */
    int file_count;                  /* Count of active files */
    DiskBlock *blocks;               /* Dynamically allocated array of DiskBlocks */
    FileEntry files[MAX_FILES];      /* Fixed-capacity file directory table */
} DiskSystem;

/* Binary persistence header written before block & file arrays */
typedef struct StateHeader {
    unsigned int magic;
    int version;
    int total_blocks;
    int used_blocks;
    int free_blocks;
    int file_count;
} StateHeader;

/* Core Linked File Allocation Operations */
int init_disk(DiskSystem *disk, int total_blocks);
void free_disk(DiskSystem *disk);
void rebuild_pointers(DiskSystem *disk);

int is_valid_filename(const char *name);
int find_file_index(const DiskSystem *disk, const char *name);

OpStatus create_file(DiskSystem *disk, const char *name, int num_blocks,
                     AllocMode mode, int *out_sequence, int *out_len);
OpStatus search_file(const DiskSystem *disk, const char *name,
                     FileEntry *out_entry, int *out_sequence, int *out_len);
OpStatus delete_file(DiskSystem *disk, const char *name,
                     int *out_freed_sequence, int *out_len);

/* Persistence Helpers */
OpStatus save_disk_state(const DiskSystem *disk, const char *state_path);
OpStatus load_disk_state(DiskSystem *disk, const char *state_path);

/* Display & JSON Output Functions */
void display_disk_status(const DiskSystem *disk);
void display_files(const DiskSystem *disk);
void print_json_status(const DiskSystem *disk, int success, const char *message,
                       const char *action, const FileEntry *highlight_file,
                       const int *sequence, int seq_len);

#endif /* LINKED_ALLOCATION_H */
