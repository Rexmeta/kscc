---
name: Production directory baseline
description: Recovery rule for an empty production member-service directory after publishing.
---

Publishing with the development-data overwrite option may still leave the production member-service tables empty. Restore the approved Korea-China directory baseline only when the organizations table has no rows; never overwrite or merge into an environment that already contains organization data.

**Why:** A successful republish and an explicitly selected data overwrite both left the live directory API returning zero organizations while development retained the approved records.

**How to apply:** Treat a completely empty directory as an initialization failure. Seed the fixed, user-approved baseline transactionally and idempotently, preserve multilingual records and review evidence, and leave any non-empty database untouched.