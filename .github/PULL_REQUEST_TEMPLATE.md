## Summary

<!-- Briefly describe what this PR changes and why. -->

## Type of Change

- [ ] Bug fix (non-breaking change that fixes an issue)
- [ ] New feature (non-breaking change that adds functionality)
- [ ] UI theme / accessibility / copywriting polish
- [ ] New deterministic auditor or persona preset (`presets/personas/`)
- [ ] Refactor / modularization / build & CI
- [ ] Documentation update

## Verification Checklist

- [ ] Backend unit & integration tests pass (`.venv/bin/pytest -v`)
- [ ] Frontend typecheck & production build pass (`cd frontend && npm run typecheck && npm run build`)
- [ ] If touching UI styles/components, verified contrast & readability in both **Light** (`overleaf` / `editorial` / `gemini`) and **Dark** (`midnight` / `vscode` / `obsidian`) themes
- [ ] Verified 100% open-source privacy hygiene (zero personal usernames/paths, internal hostnames, tokens, or unpublished paper names)
- [ ] Kept all CLI commands, HTTP API routes, and SQLite migrations backward-compatible

## Screenshots (if UI change)

<!-- Attach before/after screenshots using the synthetic VectorPulse demo paper (`paperops demo`). -->
