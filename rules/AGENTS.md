# Commit Pilot Rules

When the user asks to open Commit Pilot, generate a commit message visually, or stage/review diffs in Commit Pilot:
1. Prefer invoking the `open_commit_pilot` MCP tool from `agy-commit-pilot_commit-pilot` so the interactive Commit Pilot UI opens directly in Antigravity.
2. Never run `git commit` automatically during commit message generation unless the user explicitly clicks commit or explicitly asks you to execute the commit.
