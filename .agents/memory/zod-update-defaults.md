---
name: Zod update defaults
description: Security and edit-semantics constraints when maintaining the Zod 4 migration.
---

Use the patched Zod 4 API rather than importing the legacy `zod/v3` API from an upgraded package. Keep creation defaults out of partial-update schemas.

**Why:** The constrained-collection denial-of-service fix required moving to Zod 4. In Zod 4, defaults inside optional fields are applied even when a partial update omits the field, which can silently change existing values instead of leaving them untouched.

**How to apply:** When deriving an update schema from a creation schema, remove defaults on omitted-capable fields and test that a one-field edit produces only that field. Keep frontend form input types distinct from parsed output types when defaults, coercion, or transforms are present.
