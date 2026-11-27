---
name: commit-assistant
description: Open the Commit Pilot visual workspace to inspect git diff, stage files, configure commit prompts, and generate standard Conventional Commit messages without auto-committing.
---

# Commit Pilot Assistant

Use this skill when the user wants to:
- Open the Commit Pilot UI panel (`open_commit_pilot`) to visually stage files (`git add`), inspect diffs, configure prompts, copy commit messages, or commit after preview.
- Generate a standard Conventional Commit message from the current git diff without committing automatically.

## Workflow

1. Call the MCP tool `open_commit_pilot` (pass `repoPath` if the user named a specific repository path, or `{}` to open the current workspace view).
2. If the user asks you directly in chat to draft a commit message from current changes, inspect `git status` and `git diff --staged` (falling back to `git diff` when staged is empty), analyze business intent and impact, and present a Conventional Commit message without running `git commit`.
