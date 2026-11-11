---
name: Member brochure access
description: Privacy rules for company and product brochures attached to member directory profiles.
---

Company and product brochures must remain private in object storage and be served through an authenticated endpoint that checks the member's current visibility and active status. Do not expose raw storage paths or make brochure objects public.

**Why:** A member can become private or inactive after a brochure is uploaded; a durable public object URL would bypass the directory's current visibility rules.

**How to apply:** When adding brochure types or changing member publication controls, preserve private object ACLs and authorize each download against the latest member record.
