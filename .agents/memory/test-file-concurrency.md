---
name: Test file concurrency
description: Why npm test runs files serially
---
Test files share one development database, so `npm test` must keep `--test-concurrency=1`.

**Why:** after the big regression file was split, running files in parallel made survey tests fail on shared rows.

**How to apply:** keep the flag when editing the test script; new DB tests still need uniquely owned fixtures.
