import assert from "node:assert/strict";
import { test } from "node:test";
import { getApplicationStatus, isReviewOverdue } from "./resourceCenter";

test("policy application state uses Seoul's calendar day and never leaves expired notices open", () => {
  assert.equal(
    getApplicationStatus("2026-11-09", "2026-11-10", new Date("2026-11-10T14:59:00.000Z")),
    "open",
  );
  assert.equal(
    getApplicationStatus("2026-11-09", "2026-11-10", new Date("2026-11-10T15:00:00.000Z")),
    "closed",
  );
  assert.equal(
    getApplicationStatus("2026-11-11", "2026-11-20", new Date("2026-11-10T03:00:00.000Z")),
    "upcoming",
  );
});

test("policy dates with no period, invalid dates, or reversed ranges are not presented as open", () => {
  assert.equal(getApplicationStatus(null, null), "undated");
  assert.equal(getApplicationStatus("not-a-date", "2026-12-01"), "unknown");
  assert.equal(getApplicationStatus("2026-12-10", "2026-12-01"), "unknown");
});

test("review due dates use Seoul's calendar day and ignore missing or invalid dates", () => {
  assert.equal(isReviewOverdue("2026-11-09", new Date("2026-11-10T14:59:00.000Z")), true);
  assert.equal(isReviewOverdue("2026-11-10", new Date("2026-11-10T14:59:00.000Z")), false);
  assert.equal(isReviewOverdue("2026-11-11", new Date("2026-11-10T14:59:00.000Z")), false);
  assert.equal(isReviewOverdue("not-a-date", new Date("2026-11-10T14:59:00.000Z")), false);
  assert.equal(isReviewOverdue(null, new Date("2026-11-10T14:59:00.000Z")), false);
});
