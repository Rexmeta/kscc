import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { gzipSync } from "node:zlib";
import type { Server } from "node:http";
import express from "express";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  eventSchema,
  newsSchema,
  organizationMemberSchema,
  resourceSchema,
} from "../client/src/components/admin/adminSchemas";
import {
  insertPartnerSchema,
  insertPostSchema,
  memberServiceConnectionDraftUpdateSchema,
  updatePartnerSchema,
} from "../shared/schema";
import { surveySettingsSchema } from "../shared/survey";

async function resolveForm<S extends z.ZodObject>(schema: S, input: z.input<S>) {
  return zodResolver(schema)(input, {}, {
    fields: {},
    shouldUseNativeValidation: false,
    criteriaMode: "all",
  });
}

async function startServer(app: express.Express) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, url: `http://127.0.0.1:${address.port}` };
}

async function closeServer(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test("patched Zod rejects oversized collections before validating their elements", () => {
  let visited = 0;
  const item = z.string().superRefine(() => { visited += 1; });
  const bounded = z.array(item).max(3);
  const result = bounded.safeParse(Array(100_000).fill("item"));
  assert.equal(result.success, false);
  assert.equal(visited, 0);
  if (!result.success) {
    assert.equal(result.error.issues.length, 1);
    assert.equal(result.error.issues[0].code, "too_big");
  }
});

test("form resolvers retain defaults, transforms, and field errors with Zod 4", async () => {
  const news = await resolveForm(newsSchema, { title: "News", excerpt: "Summary" });
  assert.deepEqual(news.errors, {});
  assert.equal(news.values.isPublished, false);

  const invalidNews = await resolveForm(newsSchema, { title: "", excerpt: "Summary" });
  assert.equal(invalidNews.errors.title?.message, "제목을 입력해주세요");

  const event = await resolveForm(eventSchema, {
    title: "Event", description: "Summary", eventDate: "2026-11-05T10:00",
    location: "Seoul", category: "networking", capacity: NaN, fee: NaN,
  });
  assert.deepEqual(event.errors, {});
  assert.equal(event.values.capacity, undefined);
  assert.equal(event.values.fee, 0);
  assert.equal(event.values.eventType, "offline");
  assert.equal(event.values.isPublic, true);

  const resource = await resolveForm(resourceSchema, { title: "Report", category: "reports" });
  assert.deepEqual(resource.errors, {});
  assert.equal(resource.values.visibility, "public");
  assert.equal(resource.values.isPublished, false);

  const member = await resolveForm(organizationMemberSchema, {
    name: "Member", position: "Director", category: "board",
  });
  assert.deepEqual(member.errors, {});
  assert.equal(member.values.isActive, true);
  assert.equal(member.values.sortOrder, 0);
});

test("partner and survey resolvers preserve normalization and date coercion", async () => {
  const partner = await resolveForm(insertPartnerSchema, {
    name: " Partner ", logo: "cdn.example.test/logo.png", website: " ",
    nameZh: " ", category: "partner",
  });
  assert.deepEqual(partner.errors, {});
  assert.equal(partner.values.name, "Partner");
  assert.equal(partner.values.logo, "https://cdn.example.test/logo.png");
  assert.equal(partner.values.website, null);
  assert.equal(partner.values.nameZh, null);

  const unsafe = await resolveForm(insertPartnerSchema, {
    name: "Partner", logo: "javascript:alert(1)", category: "partner",
  });
  assert.ok(unsafe.errors.logo);

  const survey = await resolveForm(surveySettingsSchema, {
    title: " Survey ", description: " Description ", externalUrl: "https://example.test/survey",
    isActive: true, startsAt: "2026-11-05T01:00:00Z", endsAt: "2026-11-06T01:00:00Z",
  });
  assert.deepEqual(survey.errors, {});
  assert.equal(survey.values.title, "Survey");
  assert.ok(survey.values.startsAt instanceof Date);
  assert.ok(survey.values.endsAt instanceof Date);
  assert.equal(survey.values.displayOrder, 0);
});

test("partial partner updates do not apply creation defaults or accept empty updates", () => {
  assert.equal(updatePartnerSchema.safeParse({}).success, false);
  assert.deepEqual(updatePartnerSchema.parse({ name: " Renamed " }), { name: "Renamed" });
  assert.deepEqual(updatePartnerSchema.parse({ isActive: false }), { isActive: false });
  assert.deepEqual(updatePartnerSchema.parse({ order: 2 }), { order: 2 });
  assert.equal(updatePartnerSchema.safeParse({ website: "javascript:alert(1)" }).success, false);
});

test("partial connection drafts preserve the existing language unless explicitly changed", () => {
  assert.deepEqual(memberServiceConnectionDraftUpdateSchema.parse({ purpose: "Updated" }), { purpose: "Updated" });
  assert.deepEqual(memberServiceConnectionDraftUpdateSchema.parse({ language: "zh" }), { language: "zh" });
});

test("Drizzle insert schemas and partial post updates accept Zod 4 values", () => {
  const parsed = insertPostSchema.parse({
    postType: "news", slug: "dependency-compatibility", primaryLocale: "ko",
    authorId: "3d97554a-927d-4e01-866e-7812dbeecf47",
  });
  assert.equal(parsed.postType, "news");
  assert.equal(insertPostSchema.safeParse({ postType: "invalid" }).success, false);
  assert.deepEqual(insertPostSchema.partial().parse({ slug: "renamed" }), { slug: "renamed" });
});

test("compressed request errors return 400 without breaking subsequent requests", async () => {
  const app = express();
  app.use(express.json());
  app.post("/body", (req, res) => { res.json(req.body); });
  app.use((error: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.status || 500).json({ message: "Invalid body" });
  });
  const { server, url } = await startServer(app);
  try {
    const compressed = gzipSync('{"ok":true}');
    const invalid = await fetch(`${url}/body`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
      body: Buffer.concat([compressed, Buffer.from("trailing invalid bytes")]),
    });
    assert.equal(invalid.status, 400);
    await invalid.arrayBuffer();
    const valid = await fetch(`${url}/body`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
      body: compressed,
    });
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), { ok: true });
  } finally {
    await closeServer(server);
  }
});

test("post query validation retains the public 400 error response shape", async () => {
  const { default: postsRouter } = await import("./routes/posts");
  const app = express();
  app.use("/api/posts", postsRouter);
  const { server, url } = await startServer(app);
  try {
    const response = await fetch(`${url}/api/posts?limit=101`);
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.equal(body.message, "Invalid query parameters");
    assert.ok(Array.isArray(body.errors));
    assert.deepEqual(body.errors[0].path, ["limit"]);
  } finally {
    await closeServer(server);
  }
});
