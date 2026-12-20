import { randomUUID } from "node:crypto";
import { after } from "node:test";
import { posts } from "@shared/schema";
import { AUTH_SESSION_COOKIE, CSRF_COOKIE } from "./auth";

// The API authenticates with an HttpOnly session cookie plus a double-submit
// CSRF token; tests must exercise that same contract.
export function authHeaders(token: string): Record<string, string> {
  const csrfToken = "regression-csrf-token";
  return {
    Cookie: `${AUTH_SESSION_COOKIE}=${token}; ${CSRF_COOKIE}=${csrfToken}`,
    "x-csrf-token": csrfToken,
    "Sec-Fetch-Site": "same-origin",
  };
}

export const databaseAvailable = Boolean(process.env.DATABASE_URL);

export async function getDatabase() {
  const [{ db, pool }, { storage }] = await Promise.all([
    import("./db"),
    import("./storage"),
  ]);
  return { db, pool, storage };
}

if (databaseAvailable) {
  after(async () => {
    const { pool } = await getDatabase();
    await pool.end();
  });
}

export async function createPost(
  db: Awaited<ReturnType<typeof getDatabase>>["db"],
  options: {
    primaryLocale?: "ko" | "en" | "zh";
    slugPrefix: string;
  },
) {
  const [post] = await db
    .insert(posts)
    .values({
      postType: "news",
      status: "published",
      visibility: "public",
      slug: `${options.slugPrefix}-${randomUUID()}`,
      primaryLocale: options.primaryLocale || "ko",
      publishedAt: new Date(),
    })
    .returning();
  return post;
}

