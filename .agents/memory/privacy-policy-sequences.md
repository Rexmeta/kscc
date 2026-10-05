---
name: Privacy policy sequence constraint
description: Development database behavior for ordering current and archived privacy policy versions.
---

The development database still enforces `sequence > 0` for privacy policy versions even after the project’s `db:push` reports success with a schema check allowing zero. Do not seed a version with sequence zero unless the target database constraint has been verified.

**Why:** The existing check constraint was not changed by the successful Drizzle push, and zero caused application startup to fail.

**How to apply:** Keep archived and current policy version rows on distinct positive sequence values. Do not use `db:migrate` to replay older migrations without checking the development migration journal.
