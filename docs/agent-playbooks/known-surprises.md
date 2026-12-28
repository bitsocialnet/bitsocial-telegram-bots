# Known Surprises

Log of repo-specific surprises and their mitigations. Add new entries when confirmed by the developer.

## Format

```
### <Short title>
- **Surprise:** What was unexpected
- **Mitigation:** How to handle it
- **Date:** When discovered
```

---

### A healthy feed loop can have zero boards
- **Surprise:** The old single 5chan directory file returned HTTP 404. Fetch failures became empty lists, so a running bot could silently send nothing.
- **Mitigation:** When changing list sources, run the parser against the published defaults and board files. Check that the result includes a known safe board such as `/g/` and excludes unsafe boards.
- **Date:** 2026-12-28
