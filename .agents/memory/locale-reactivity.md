---
name: Locale reactivity
description: Ensure shared UI components update immediately when the interface language changes.
---

Components that render strings through the global `t()` helper must also consume `useLanguage()` so they rerender after a language selection. Hardcoded labels, metadata, dates, and accessibility names still need explicit localized values.

**Why:** The shared footer used translated navigation strings but did not subscribe to language context, and its remaining hardcoded Korean labels stayed unchanged in Chinese mode.

**How to apply:** In shared layout and card components, read the current language from context, localize all visible labels and metadata, then verify the full page in each supported locale.
