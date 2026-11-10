export type ApplicationStatus = "upcoming" | "open" | "closed" | "undated" | "unknown";

function dateInSeoul(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const value = (type: string) => parts.find((part) => part.type === type)?.value || "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

function dateOnly(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  if (!match || Number.isNaN(Date.parse(`${match[1]}T00:00:00Z`))) return null;
  return match[1];
}

export function getApplicationStatus(
  startsAt: string | null | undefined,
  endsAt: string | null | undefined,
  now = new Date(),
): ApplicationStatus {
  if (!startsAt && !endsAt) return "undated";
  const start = dateOnly(startsAt);
  const end = dateOnly(endsAt);
  if ((startsAt && !start) || (endsAt && !end) || (start && end && start > end)) return "unknown";

  const today = dateInSeoul(now);
  if (end && end < today) return "closed";
  if (start && start > today) return "upcoming";
  return "open";
}

export function isReviewOverdue(
  reviewDueAt: string | null | undefined,
  now = new Date(),
): boolean {
  const dueDate = dateOnly(reviewDueAt);
  return Boolean(dueDate && dueDate < dateInSeoul(now));
}
