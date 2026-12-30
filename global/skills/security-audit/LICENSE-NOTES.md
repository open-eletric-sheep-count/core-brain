# License notes — security-audit skill

- Upstream: https://github.com/cloudflare/security-audit-skill, folder `skills/security-audit`.
- Version copied: commit ff8913ca900023b4b50b7d0db54fb9c321d7d29f (2026-12-17), copied on 2026-12-30.
- License: MIT, Copyright (c) 2025-2026 Cloudflare, Inc. The full text is `LICENSE`, in this folder,
  copied verbatim from the upstream repository.
- Every upstream file is kept unchanged. Two additions belong to core-brain, not to Cloudflare:
  - `data/` — instructions to fetch the NVD feeds for offline lookups (the feeds themselves are never
    committed nor published);
  - `search-questions.txt` — sample questions for core-brain's skill search.
- How core-brain uses the skill before a publish: see the `core-brain-dependency-audit` skill.
- To update: copy the upstream folder over this one, keeping `data/`, `search-questions.txt` and this file,
  then update the commit above.
