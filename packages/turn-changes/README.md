# @omnibuddy/turn-changes

The Node host opens one store per Agent data directory. Pi supplies successful `edit` and `write` calls, including nested calls in Code Mode. A turn spans one user request (`runId`), including all of its model steps. Shell and MCP calls are outside the capture scope.

## Storage

The host keeps review data under `<agentDir>/turn-change-sets/<sessionId>/`. Desktop, SSH and cloud sessions use the data directory of the machine that ran Pi.

- `index.json` holds file names, counts, tool IDs, sizes and undo state. Conversation history reads only this index for changes.
- `<runId>.json` holds unified diff hunks and content hashes. A single edit reuses its turn patch. Multiple edits retain their individual patches alongside the combined change. A turn with no remaining changes creates no detail file.

Detail files contain plaintext, including unchanged context lines. Capture excludes paths outside the workspace, common credential paths, links, binary data and invalid UTF-8. The path filter cannot detect secrets in arbitrary text files.

The default limits in `src/store.ts` are 16 MiB per detail, 100 details or 32 MiB per session, and 3,200 details or 1 GiB per Agent directory. Size limits count detail files. Eviction removes the corresponding undo history. Removing a session clears its review directory and leaves workspace files in place.

## Review sources

The turn source follows the latest reply with file changes. Earlier replies with changes appear in the source menu in reverse chronological order. Selecting one or opening review from a reply pins its `runId` until the user selects another source or reply. The reply and panel use the same summary. Expired details cannot be reconstructed from the working tree.

Opening review directly starts with unstaged changes. When Git or a working tree is unavailable, the panel keeps the selected Git source and shows an empty state. The host runs `readGitReview` on demand, scoped to the workspace. Git views are read-only and create no persistent review data.

| Source | Comparison |
| --- | --- |
| Unstaged | Index to working tree, plus untracked files that Git does not ignore |
| Staged | HEAD to index, or the empty tree to index before the first commit |

Git reports tracked line counts via `--numstat`. For untracked files the host counts text lines in up to 200 entries with a 16 MiB scan budget. Incomplete totals are labeled. Expanding a file requests its patch separately. Git previews are limited to 2 MiB and 50,000 changed lines. Binary, protected and conflicted files have no text preview.

## Restoring files

Undo and redo verify every file against its expected hash and check that applying the patch reproduces the target content. A conflict stops the operation. Undo removes files created by the captured writes. Redo recreates them. External changes between two writes to the same file and incomplete captures allow review only. Ordinary write failures trigger a rollback attempt. A process crash during a multi-file restore can leave a partial result.
