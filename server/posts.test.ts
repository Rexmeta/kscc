import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import express from "express";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import { and, desc, eq, inArray } from "drizzle-orm";
import {
  eventRegistrations,
  consentEvidence,
  consentEvidenceAccessLog,
  memberCodeOfConductVersions,
  privacyPolicyVersions,
  insertInquiryReplySchema,
  insertInquirySchema,
  insertPartnerSchema,
  memberProfileSchema,
  inquiries,
  members,
  memberServiceImportBatches,
  memberServiceImportRows,
  memberServiceOrganizationLocalizations,
  memberServiceOrganizations,
  organizationMembers,
  partners,
  permissions,
  postMeta,
  postTranslations,
  postTranslationHistory,
  posts,
  rolePermissions,
  roles,
  surveySettings,
  surveySettingsHistory,
  surveySettingsSchema,
  tiers,
  userMemberships,
  users,
  updatePartnerSchema,
} from "@shared/schema";
import { EVENT_META_KEYS } from "@shared/postMetaKeys";
import { getPostPermissionKey } from "./postPermissions";
import { canReadPost, publicPostAccess, type PostAccessContext } from "./postAccess";
import {
  InvalidPostScheduleError,
  getResourceAclSyncMarker,
  validatePostSchedule,
} from "./postScheduling";
import {
  getResourceObjectAclVisibility,
} from "./objectStorage";
import { ScheduledPublicationRunner } from "./scheduledPublications";
import {
  CONSENT_EVIDENCE_ACCESS_LOG_CLEANUP_BATCH_SIZE,
  getConsentEvidenceAccessLogRetentionCutoff,
} from "./consentEvidenceRetention";
import {
  AuthorizationStateError,
  DuplicateInquiryError,
  EventRegistrationError,
  storage,
  UserDeletionError,
} from "./storage";
import { EmailService } from "./email";
import {
  AUTH_SESSION_COOKIE,
  BCRYPT_WORK_FACTOR,
  CSRF_COOKIE,
  hashPassword,
  issueAuthToken,
  needsPasswordRehash,
  verifyAuthToken,
} from "./auth";
import {
  isExecutiveManagementCategory,
  ORGANIZATION_CATEGORY_LABELS,
  ORGANIZATION_CATEGORY_ORDER,
  sortOrganizationMembers,
} from "@shared/organization";
import { getSurveyStatus, isSurveyVisible } from "@shared/survey";
import { INITIAL_MEMBER_CODE_OF_CONDUCT_CONTENT } from "@shared/memberCodeOfConduct";
import {
  CURRENT_TERMS_VERSION,
} from "@shared/policies";
import {
  INITIAL_PRIVACY_POLICY_VERSION,
  LEGACY_PRIVACY_POLICY_CONTENT,
  LEGACY_PRIVACY_POLICY_VERSION,
  PRIVACY_POLICY_SLUG,
} from "@shared/privacyPolicy";
import {
  canAccessObject,
  ObjectPermission,
} from "./objectAcl";
import { canMutateObjectAcl, ObjectStorageService } from "./objectStorage";
import {
  canExposeMetaKey,
  getMetaValueType,
  isMetaKeyForPostType,
  validatePostMetaValue,
} from "@shared/postMetaKeys";
import { getMemberServiceFlags } from "./memberServiceFlags";

import { authHeaders, createPost, databaseAvailable, getDatabase } from "./testHelpers";

test("post visibility policy separates administrator and editor access", () => {
  const now = new Date();
  const editor: PostAccessContext = {
    userId: randomUUID(),
    isAdmin: false,
    isEditor: true,
    managedPostTypes: new Set(["news"]),
    canReadMembers: false,
    canReadPremium: false,
  };
  const memberEditor: PostAccessContext = {
    ...editor,
    canReadMembers: true,
    canReadPremium: true,
  };
  const admin: PostAccessContext = {
    userId: randomUUID(),
    isAdmin: true,
    isEditor: false,
    managedPostTypes: new Set(["news", "event", "resource", "page"]),
    canReadMembers: true,
    canReadPremium: true,
  };
  const post = (overrides: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    postType: "news",
    status: "draft",
    visibility: "public",
    slug: "policy-test",
    primaryLocale: "ko",
    publishedAt: now,
    expiresAt: null,
    ...overrides,
  } as any);

  assert.equal(canReadPost(post(), editor), true);
  assert.equal(canReadPost(post({ postType: "event" }), editor), false);
  assert.equal(canReadPost(post({ status: "archived" }), editor), false);
  assert.equal(canReadPost(post({ visibility: "members" }), editor), false);
  assert.equal(canReadPost(post({ visibility: "members" }), memberEditor), true);
  assert.equal(canReadPost(post({ visibility: "premium" }), memberEditor), true);
  assert.equal(canReadPost(post({ visibility: "internal" }), memberEditor), false);
  assert.equal(canReadPost(post({
    status: "published",
    publishedAt: new Date(now.getTime() + 60_000),
  }), editor), false);
  assert.equal(canReadPost(post({
    status: "draft",
    publishedAt: new Date(now.getTime() + 60_000),
  }), editor), true);
  assert.equal(canReadPost(post({
    postType: "resource",
    status: "draft",
    visibility: "internal",
  }), admin), true);
  assert.equal(canReadPost(post({ status: "archived", visibility: "internal" }), admin), true);
  assert.equal(canReadPost(post({ status: "draft" }), publicPostAccess), false);
});

test("scheduled publications respect clock boundaries, restart retries, and idempotency", async () => {
  const scheduledAt = new Date("2026-08-31T12:00:00.000Z");
  const before = new Date(scheduledAt.getTime() - 1);
  const resource = {
    id: randomUUID(),
    postType: "resource",
    status: "draft",
    visibility: "public",
    slug: "scheduled-resource",
    primaryLocale: "ko",
    authorId: randomUUID(),
    publishedAt: null,
    scheduledAt,
    expiresAt: null,
    createdAt: before,
    updatedAt: before,
  } as any;
  const fileMeta = {
    id: randomUUID(),
    postId: resource.id,
    key: "resource.fileUrl",
    value: null,
    valueText: "/objects/scheduled-resource",
    valueNumber: null,
    valueBoolean: null,
    valueTimestamp: null,
    createdAt: before,
    updatedAt: before,
  } as any;
  let claimCount = 0;
  let aclAttempts = 0;
  let aclFailuresRemaining = 1;
  let marker: string | undefined;
  const cleanupCalls: Array<{ cutoff: Date; now: Date; limit?: number }> = [];
  const fakeStorage = {
    claimDueScheduledPosts: async (now: Date, _limit: number) => {
      if (now < scheduledAt || claimCount > 0) return [];
      claimCount += 1;
      resource.status = "published";
      resource.publishedAt = scheduledAt;
      resource.updatedAt = now;
      return [resource];
    },
    getResourcePostsNeedingAcl: async (_now: Date, _limit: number) =>
      resource.status === "published" ? [resource] : [],
    getPostMeta: async (_postId: string, key: string) =>
      key === "resource.fileUrl"
        ? fileMeta
        : marker
          ? { ...fileMeta, key, valueText: marker }
          : undefined,
    markResourceAclSynchronized: async (_postId: string, nextMarker: string) => {
      marker = nextMarker;
    },
    cleanupConsentEvidenceAccessLog: async (options: {
      cutoff: Date;
      now: Date;
      limit?: number;
    }) => {
      cleanupCalls.push(options);
      return { deleted: 0, held: 0 };
    },
  };
  const events: string[] = [];
  const objectStorage = {
    updateObjectEntityAclVisibility: async () => {
      aclAttempts += 1;
      if (aclFailuresRemaining > 0) {
        aclFailuresRemaining -= 1;
        throw new Error("temporary object storage failure");
      }
      return "/objects/scheduled-resource";
    },
  };
  const options = {
    storage: fakeStorage,
    logger: (event: string) => events.push(event),
    objectStorageFactory: () => objectStorage,
  };

  const beforeRun = await new ScheduledPublicationRunner(options).runOnce(before);
  assert.deepEqual(beforeRun, {
    published: 0,
    aclSynchronized: 0,
    consentEvidenceAccessLogDeleted: 0,
    consentEvidenceAccessLogHeld: 0,
    failures: 0,
  });
  assert.equal(resource.status, "draft");

  const firstDueRun = await new ScheduledPublicationRunner(options).runOnce(scheduledAt);
  assert.equal(firstDueRun.published, 1);
  assert.equal(firstDueRun.aclSynchronized, 0);
  assert.equal(firstDueRun.failures, 1);
  assert.equal(resource.publishedAt, scheduledAt);

  // A restarted worker cannot claim the already-published row, but it retries
  // the ACL operation whose durable marker was not written.
  const restartedRun = await new ScheduledPublicationRunner(options).runOnce(
    new Date(scheduledAt.getTime() + 1),
  );
  assert.deepEqual(restartedRun, {
    published: 0,
    aclSynchronized: 1,
    consentEvidenceAccessLogDeleted: 0,
    consentEvidenceAccessLogHeld: 0,
    failures: 0,
  });
  assert.equal(claimCount, 1);
  assert.equal(aclAttempts, 2);

  const idempotentRun = await new ScheduledPublicationRunner(options).runOnce(
    new Date(scheduledAt.getTime() + 2),
  );
  assert.deepEqual(idempotentRun, {
    published: 0,
    aclSynchronized: 0,
    consentEvidenceAccessLogDeleted: 0,
    consentEvidenceAccessLogHeld: 0,
    failures: 0,
  });
  assert.equal(aclAttempts, 2);
  assert.ok(events.includes("posts_published"));
  assert.ok(events.includes("resource_acl_sync_failed"));
  assert.equal(cleanupCalls[0]?.limit, CONSENT_EVIDENCE_ACCESS_LOG_CLEANUP_BATCH_SIZE);
  assert.equal(
    cleanupCalls[0]?.cutoff.toISOString(),
    getConsentEvidenceAccessLogRetentionCutoff(before).toISOString(),
  );
  assert.ok(events.includes("consent_evidence_access_log_cleanup"));
});

test(
  "consent-evidence access cleanup is bounded, honors audit holds, and survives administrator deletion",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const suffix = randomUUID();
    const admin = await storage.createUser({
      email: `consent-retention-${suffix}@example.test`,
      password: "test-password",
      name: "Consent Retention Admin",
      role: "admin",
      userType: "staff",
    });
    const oldAccessedAt = new Date("2022-01-01T00:00:00.000Z");
    const now = new Date("2026-09-16T00:00:00.000Z");
    const holdUntil = new Date("2027-01-01T00:00:00.000Z");
    const [deletable, held] = await db.insert(consentEvidenceAccessLog).values([
      {
        adminUserId: admin.id,
        subjectType: "account",
        subjectId: randomUUID(),
        action: "view",
        accessedAt: oldAccessedAt,
      },
      {
        adminUserId: admin.id,
        subjectType: "account",
        subjectId: randomUUID(),
        action: "export",
        accessedAt: oldAccessedAt,
        retentionHoldUntil: holdUntil,
      },
    ]).returning();

    try {
      await db.delete(users).where(eq(users.id, admin.id));
      const cleanup = await storage.cleanupConsentEvidenceAccessLog({
        cutoff: getConsentEvidenceAccessLogRetentionCutoff(now),
        now,
        limit: 1,
      });
      assert.equal(cleanup.deleted, 1);
      assert.equal(cleanup.held, 1);

      const heldRecord = await db
        .select()
        .from(consentEvidenceAccessLog)
        .where(eq(consentEvidenceAccessLog.id, held.id));
      assert.equal(heldRecord[0]?.adminUserId, null);
      assert.equal(heldRecord[0]?.retentionHoldUntil?.toISOString(), holdUntil.toISOString());
      assert.deepEqual(
        await db
          .select({ id: consentEvidenceAccessLog.id })
          .from(consentEvidenceAccessLog)
          .where(eq(consentEvidenceAccessLog.id, deletable.id)),
        [],
      );

      assert.equal(
        await storage.setConsentEvidenceAccessLogRetentionHold(held.id, null),
        true,
      );
      const releasedCleanup = await storage.cleanupConsentEvidenceAccessLog({
        cutoff: getConsentEvidenceAccessLogRetentionCutoff(now),
        now,
        limit: CONSENT_EVIDENCE_ACCESS_LOG_CLEANUP_BATCH_SIZE,
      });
      assert.equal(releasedCleanup.deleted, 1);
    } finally {
      await db
        .delete(consentEvidenceAccessLog)
        .where(inArray(consentEvidenceAccessLog.id, [deletable.id, held.id]));
      await db.delete(users).where(eq(users.id, admin.id));
    }
  },
);

test("scheduled post rules reject conflicting states and resource ACLs follow time windows", () => {
  const scheduledAt = new Date("2026-08-31T12:00:00.000Z");
  assert.throws(
    () => validatePostSchedule({
      status: "published",
      publishedAt: null,
      scheduledAt,
      expiresAt: null,
    }),
    (error: unknown) => error instanceof InvalidPostScheduleError,
  );
  assert.throws(
    () => validatePostSchedule({
      status: "draft",
      publishedAt: null,
      scheduledAt,
      expiresAt: scheduledAt,
    }),
    (error: unknown) => error instanceof InvalidPostScheduleError,
  );
  assert.doesNotThrow(() => validatePostSchedule({
    status: "draft",
    publishedAt: null,
    scheduledAt: new Date(scheduledAt.getTime() - 60_000),
    expiresAt: null,
  }));

  const expiresAt = new Date(scheduledAt.getTime() + 60_000);
  const post = {
    status: "published",
    visibility: "public",
    publishedAt: scheduledAt,
    expiresAt,
  } as any;
  assert.equal(
    getResourceObjectAclVisibility(post, new Date(scheduledAt.getTime() - 1)),
    "private",
  );
  assert.equal(getResourceObjectAclVisibility(post, scheduledAt), "public");
  assert.equal(
    getResourceObjectAclVisibility(post, expiresAt),
    "private",
  );
});

test("post metadata contracts keep public and management fields separate", () => {
  assert.equal(isMetaKeyForPostType("news", "news.category"), true);
  assert.equal(isMetaKeyForPostType("event", "news.category"), false);
  assert.equal(getMetaValueType("event.eventDate"), "timestamp");
  assert.equal(getMetaValueType("event.fee"), "number");

  assert.equal(canExposeMetaKey("news", "news.images", false), true);
  assert.equal(canExposeMetaKey("news", "news.viewCount", false), false);
  assert.equal(canExposeMetaKey("news", "internal.workflow", false), false);
  assert.equal(canExposeMetaKey("news", "news.viewCount", true), true);

  assert.doesNotThrow(() =>
    validatePostMetaValue("event", "event.capacity", 100),
  );
  assert.doesNotThrow(() =>
    validatePostMetaValue("event", "event.eventDate", new Date()),
  );
  assert.throws(() =>
    validatePostMetaValue("event", "event.capacity", "100"),
  );
  assert.throws(() =>
    validatePostMetaValue("event", "event.eventDate", "2026-09-01"),
  );
  assert.throws(() =>
    validatePostMetaValue("news", "event.fee", 100),
  );
});

test(
  "post metadata responses are filtered for public, member, editor, and administrator access",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const originalSessionSecret = process.env.SESSION_SECRET;
    if (!process.env.SESSION_SECRET) {
      process.env.SESSION_SECRET = `post-meta-test-${randomUUID()}`;
    }
    const suffix = randomUUID();
    const admin = await storage.createUser({
      email: `post-meta-admin-${suffix}@example.test`,
      password: "test-password",
      name: "Post Metadata Admin",
      role: "admin",
      userType: "staff",
    });
    const member = await storage.createUser({
      email: `post-meta-member-${suffix}@example.test`,
      password: "test-password",
      name: "Post Metadata Member",
      userType: "staff",
    });
    const post = await storage.createPost({
      postType: "news",
      status: "published",
      visibility: "public",
      slug: `post-meta-${suffix}`,
      primaryLocale: "ko",
      authorId: admin.id,
      publishedAt: new Date(Date.now() - 60_000),
    });

    await db.insert(postMeta).values([
      {
        postId: post.id,
        key: "news.category",
        valueText: "notice",
      },
      {
        postId: post.id,
        key: "news.viewCount",
        valueNumber: 17,
      },
      {
        postId: post.id,
        key: "internal.workflow",
        valueText: "review",
      },
    ]);

    const editorAccess: PostAccessContext = {
      userId: member.id,
      isAdmin: false,
      isEditor: true,
      managedPostTypes: new Set(["news"]),
      canReadMembers: false,
      canReadPremium: false,
    };
    const adminAccess: PostAccessContext = {
      ...editorAccess,
      userId: admin.id,
      isAdmin: true,
      isEditor: false,
    };
    const createdPostIds: string[] = [];

    const publicPost = await storage.getPostWithTranslations(post.id, undefined, publicPostAccess);
    const memberPost = await storage.getPostWithTranslations(
      post.id,
      undefined,
      { ...publicPostAccess, userId: member.id },
    );
    const editorPost = await storage.getPostWithTranslations(post.id, undefined, editorAccess);
    const adminPost = await storage.getPostWithTranslations(post.id, undefined, adminAccess);
    assert.deepEqual(publicPost?.meta.map(({ key }) => key), ["news.category"]);
    assert.deepEqual(memberPost?.meta.map(({ key }) => key), ["news.category"]);
    assert.deepEqual(editorPost?.meta.map(({ key }) => key).sort(), [
      "internal.workflow",
      "news.category",
      "news.viewCount",
    ]);
    assert.deepEqual(adminPost?.meta.map(({ key }) => key).sort(), [
      "internal.workflow",
      "news.category",
      "news.viewCount",
    ]);

    const publicList = await storage.getPosts({
      postType: "news",
      status: "published",
      search: post.slug,
      compact: true,
      access: publicPostAccess,
    });
    assert.deepEqual(publicList.posts[0]?.meta.map(({ key }) => key), ["news.category"]);

    const [{ registerRoutes }] = await Promise.all([import("./routes")]);
    const app = express();
    app.use(express.json());
    const server = await registerRoutes(app);
    const tokenFor = (id: string) => issueAuthToken({ id, sessionVersion: 0 }, process.env.SESSION_SECRET!);
    const request = (
      path: string,
      token: string,
      options: { method?: string; body?: unknown } = {},
    ) =>
      fetch(`http://127.0.0.1:${(server.address() as any).port}${path}`, {
        method: options.method,
        headers: authHeaders(token),
        ...(options.body !== undefined
          ? {
              headers: {
                ...authHeaders(token),
                "Content-Type": "application/json",
              },
              body: JSON.stringify(options.body),
            }
          : {}),
      });

    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, resolve);
      });
      const publicMeta = await request(`/api/posts/${post.id}/meta`, tokenFor(member.id));
      assert.equal(publicMeta.status, 200);
      assert.deepEqual((await publicMeta.json()).map(({ key }: { key: string }) => key), ["news.category"]);

      const hiddenKey = await request(
        `/api/posts/${post.id}/meta?key=news.viewCount`,
        tokenFor(member.id),
      );
      assert.equal(hiddenKey.status, 404);

      const adminMeta = await request(
        `/api/posts/${post.id}/meta?admin=true`,
        tokenFor(admin.id),
      );
      assert.equal(adminMeta.status, 200);
      assert.deepEqual((await adminMeta.json()).map(({ key }: { key: string }) => key).sort(), [
        "internal.workflow",
        "news.category",
        "news.viewCount",
      ]);

      const rejectedAuthorCreate = await request("/api/posts", tokenFor(admin.id), {
        method: "POST",
        body: {
          postType: "news",
          slug: `rejected-author-${suffix}`,
          primaryLocale: "ko",
          status: "draft",
          visibility: "public",
          authorId: member.id,
        },
      });
      assert.equal(rejectedAuthorCreate.status, 400);

      const actorOwnedCreate = await request("/api/posts", tokenFor(admin.id), {
        method: "POST",
        body: {
          postType: "news",
          slug: `actor-owned-${suffix}`,
          primaryLocale: "ko",
          status: "draft",
          visibility: "public",
        },
      });
      assert.equal(actorOwnedCreate.status, 201);
      const actorOwnedPost = await actorOwnedCreate.json();
      createdPostIds.push(actorOwnedPost.id);
      assert.equal(actorOwnedPost.authorId, admin.id);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.delete(posts).where(inArray(posts.id, createdPostIds));
      await db.delete(posts).where(eq(posts.id, post.id));
      await db.delete(users).where(inArray(users.id, [admin.id, member.id]));
      if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = originalSessionSecret;
    }
  },
);

test(
  "database scheduled claims are bounded, idempotent, and reconcile resource ACL markers",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const now = new Date("2026-08-31T12:00:00.000Z");
    const suffix = randomUUID();
    const [futurePost, duePost, expiredPost, invalidPost, resourcePost, approvedResourcePost, overdueResourcePost, manualPost] = await db
      .insert(posts)
      .values([
        {
          postType: "news",
          status: "draft",
          visibility: "public",
          slug: `schedule-future-${suffix}`,
          primaryLocale: "ko",
          scheduledAt: new Date(now.getTime() + 60_000),
        },
        {
          postType: "news",
          status: "draft",
          visibility: "public",
          slug: `schedule-due-${suffix}`,
          primaryLocale: "ko",
          scheduledAt: now,
        },
        {
          postType: "news",
          status: "draft",
          visibility: "public",
          slug: `schedule-expired-${suffix}`,
          primaryLocale: "ko",
          scheduledAt: new Date(now.getTime() - 60_000),
          expiresAt: new Date(now.getTime() - 1),
        },
        {
          postType: "news",
          status: "draft",
          visibility: "public",
          slug: `schedule-invalid-${suffix}`,
          primaryLocale: "ko",
          scheduledAt: new Date(now.getTime() - 60_000),
          expiresAt: new Date(now.getTime() - 60_000),
        },
        {
          postType: "resource",
          status: "draft",
          visibility: "public",
          slug: `schedule-resource-pending-${suffix}`,
          primaryLocale: "ko",
          scheduledAt: now,
        },
        {
          postType: "resource",
          status: "draft",
          visibility: "public",
          slug: `schedule-resource-approved-${suffix}`,
          primaryLocale: "ko",
          scheduledAt: now,
          expiresAt: new Date(now.getTime() + 60_000),
        },
        {
          postType: "resource",
          status: "draft",
          visibility: "public",
          slug: `schedule-resource-overdue-${suffix}`,
          primaryLocale: "ko",
          scheduledAt: now,
        },
        {
          postType: "news",
          status: "draft",
          visibility: "public",
          slug: `schedule-manual-${suffix}`,
          primaryLocale: "ko",
          scheduledAt: new Date(now.getTime() + 120_000),
        },
      ])
      .returning();
    await db.insert(postMeta).values([
      { postId: resourcePost.id, key: "resource.contentType", valueText: "region" },
      { postId: resourcePost.id, key: "resource.reviewStatus", valueText: "pending" },
      { postId: resourcePost.id, key: "resource.reviewDueAt", valueText: "2027-03-31" },
      { postId: approvedResourcePost.id, key: "resource.contentType", valueText: "region" },
      { postId: approvedResourcePost.id, key: "resource.reviewStatus", valueText: "approved" },
      { postId: approvedResourcePost.id, key: "resource.reviewDueAt", valueText: "2027-03-31" },
      { postId: approvedResourcePost.id, key: "resource.fileUrl", valueText: `/objects/scheduled-${suffix}` },
      { postId: overdueResourcePost.id, key: "resource.contentType", valueText: "region" },
      { postId: overdueResourcePost.id, key: "resource.reviewStatus", valueText: "approved" },
      { postId: overdueResourcePost.id, key: "resource.reviewDueAt", valueText: "2026-08-30" },
    ]);

    try {
      assert.deepEqual(
        (await storage.claimDueScheduledPosts(new Date(now.getTime() - 1), 10))
          .map(({ id }) => id),
        [],
      );
      const claimed = await storage.claimDueScheduledPosts(now, 10);
      assert.deepEqual(
        claimed.map(({ id }) => id).sort(),
        [duePost.id, approvedResourcePost.id].sort(),
      );
      assert.equal(claimed.find(({ id }) => id === approvedResourcePost.id)?.publishedAt?.getTime(), now.getTime());
      assert.deepEqual(
        (await storage.claimDueScheduledPosts(new Date(now.getTime() + 1), 10))
          .map(({ id }) => id),
        [],
      );

      const aclCandidates = await storage.getResourcePostsNeedingAcl(now, 10);
      assert.ok(aclCandidates.some(({ id }) => id === approvedResourcePost.id));
      const marker = getResourceAclSyncMarker(
        resourcePostFromClaim(claimed, approvedResourcePost),
        getResourceObjectAclVisibility(resourcePostFromClaim(claimed, approvedResourcePost), now),
      );
      await storage.markResourceAclSynchronized(approvedResourcePost.id, marker);
      assert.equal(
        (await storage.getResourcePostsNeedingAcl(now, 10))
          .some(({ id }) => id === approvedResourcePost.id),
        false,
      );
      assert.deepEqual(
        (await storage.getResourcePostsNeedingAcl(
          new Date(now.getTime() + 60_000),
          10,
        )).some(({ id }) => id === approvedResourcePost.id),
        true,
      );
      assert.equal((await storage.getPost(futurePost.id))?.status, "draft");
      assert.equal((await storage.getPost(expiredPost.id))?.status, "draft");
      assert.equal((await storage.getPost(invalidPost.id))?.status, "draft");
      assert.equal((await storage.getPost(resourcePost.id))?.status, "draft");
      assert.equal((await storage.getPost(overdueResourcePost.id))?.status, "draft");

      const manuallyPublished = await storage.updatePost(manualPost.id, {
        status: "published",
        publishedAt: now,
      });
      assert.equal(manuallyPublished?.scheduledAt, null);
      const manuallyRescheduled = await storage.updatePost(manualPost.id, {
        status: "draft",
        publishedAt: null,
        scheduledAt: new Date(now.getTime() + 120_000),
      });
      assert.equal(manuallyRescheduled?.status, "draft");
      assert.equal(manuallyRescheduled?.scheduledAt?.getTime(), now.getTime() + 120_000);
    } finally {
      await db.delete(posts).where(inArray(posts.id, [
        futurePost.id,
        duePost.id,
        expiredPost.id,
        invalidPost.id,
        resourcePost.id,
        approvedResourcePost.id,
        overdueResourcePost.id,
        manualPost.id,
      ]));
    }
  },
);

function resourcePostFromClaim(claimed: any[], fallback: any) {
  return claimed.find(({ id }) => id === fallback.id) || fallback;
}

test(
  "ACL-derived editor contexts scope post lists and details without admin escalation",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const suffix = randomUUID();
    const [newsReadPermission] = await db
      .select()
      .from(permissions)
      .where(eq(permissions.key, "news.read"))
      .limit(1);
    const [editorTier] = await db
      .select()
      .from(tiers)
      .where(eq(tiers.code, "MEMBER"))
      .limit(1);
    const [memberRole] = await db
      .select()
      .from(roles)
      .where(eq(roles.code, "member"))
      .limit(1);
    assert.ok(newsReadPermission, "ACL seed must include news.read");
    assert.ok(editorTier, "ACL seed must include the MEMBER tier");
    assert.ok(memberRole, "ACL seed must include the member role");

    const [editorRole] = await db.insert(roles).values({
      code: `news-editor-${suffix}`,
      name: "News-only editor regression role",
    }).returning();
    await db.insert(rolePermissions).values({
      roleId: editorRole.id,
      permissionId: newsReadPermission.id,
    });
    const editorUser = await storage.createUser({
      email: `news-editor-${suffix}@example.test`,
      password: "test-password",
      name: "News-only editor",
      role: "operator",
      userType: "staff",
    });
    const adminUser = await storage.createUser({
      email: `post-admin-${suffix}@example.test`,
      password: "test-password",
      name: "Post administrator",
      role: "admin",
      userType: "staff",
    });
    const regularUser = await storage.createUser({
      email: `post-member-${suffix}@example.test`,
      password: "test-password",
      name: "Regular member",
      role: "user",
      userType: "staff",
    });
    const [membership] = await db.insert(userMemberships).values({
      userId: editorUser.id,
      tierId: editorTier.id,
      roleId: editorRole.id,
    }).returning();
    const [regularMembership] = await db.insert(userMemberships).values({
      userId: regularUser.id,
      tierId: editorTier.id,
      roleId: memberRole.id,
    }).returning();

    const postOptions = [
      { postType: "news", status: "draft", visibility: "public" },
      { postType: "news", status: "published", visibility: "public" },
      { postType: "news", status: "published", visibility: "members" },
      { postType: "news", status: "published", visibility: "premium" },
      { postType: "news", status: "published", visibility: "internal" },
      { postType: "news", status: "archived", visibility: "public" },
      { postType: "event", status: "draft", visibility: "public" },
    ] as const;
    const seededPosts = await db.insert(posts).values(
      postOptions.map((options) => ({
        ...options,
        slug: `post-access-${suffix}-${options.postType}-${options.status}-${options.visibility}`,
        primaryLocale: "ko" as const,
        publishedAt: options.status === "published"
          ? new Date(Date.now() - 60_000)
          : new Date(Date.now() + 60_000),
      })),
    ).returning();

    try {
      const editorAccess = await storage.getPostAccessContext(editorUser.id, true);
      assert.equal(editorAccess.isAdmin, false);
      assert.equal(editorAccess.isEditor, true);
      assert.deepEqual([...editorAccess.managedPostTypes], ["news"]);

      const normalEditorAccess = await storage.getPostAccessContext(editorUser.id, false);
      assert.equal(normalEditorAccess.isAdmin, false);
      assert.equal(normalEditorAccess.isEditor, false);

      const regularAccess = await storage.getPostAccessContext(regularUser.id, true);
      assert.equal(regularAccess.isAdmin, false);
      assert.equal(regularAccess.isEditor, false);
      assert.equal(
        await storage.getPostWithTranslations(seededPosts[0].id, undefined, regularAccess),
        undefined,
      );

      const editorNews = await storage.getPosts({
        postType: "news",
        search: suffix,
        access: editorAccess,
      });
      assert.deepEqual(
        editorNews.posts.map(({ id }) => id).sort(),
        seededPosts.slice(0, 3).map(({ id }) => id).sort(),
      );
      assert.equal(
        (await storage.getPosts({ postType: "event", search: suffix, access: editorAccess })).total,
        0,
      );
      assert.ok(
        await storage.getPostWithTranslations(seededPosts[2].id, undefined, editorAccess),
      );
      assert.equal(
        await storage.getPostWithTranslations(seededPosts[3].id, undefined, editorAccess),
        undefined,
      );
      assert.equal(
        await storage.getPostWithTranslations(seededPosts[4].id, undefined, editorAccess),
        undefined,
      );
      assert.ok(
        await storage.getPostWithTranslations(seededPosts[0].id, undefined, editorAccess),
      );

      const adminAccess = await storage.getPostAccessContext(adminUser.id, true);
      assert.equal(adminAccess.isAdmin, true);
      assert.equal(
        (await storage.getPosts({ postType: "news", search: suffix, access: adminAccess })).total,
        6,
      );
      assert.equal(
        (await storage.getPosts({ postType: "event", search: suffix, access: adminAccess })).total,
        1,
      );
      assert.ok(
        await storage.getPostWithTranslations(seededPosts[3].id, undefined, adminAccess),
      );
    } finally {
      await db.delete(userMemberships).where(inArray(
        userMemberships.id,
        [membership.id, regularMembership.id],
      ));
      await db.delete(posts).where(inArray(posts.id, seededPosts.map(({ id }) => id)));
      await db.delete(users).where(inArray(users.id, [
        editorUser.id,
        adminUser.id,
        regularUser.id,
      ]));
      await db.delete(rolePermissions).where(eq(rolePermissions.roleId, editorRole.id));
      await db.delete(roles).where(eq(roles.id, editorRole.id));
    }
  },
);

test(
  "admin collection filters apply to rows, counts, and page boundaries together",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const suffix = randomUUID();
    const memberIds: string[] = [];
    const inquiryIds: string[] = [];
    const partnerIds: string[] = [];
    const organizationMemberIds: string[] = [];
    const surveyIds: string[] = [];

    try {
      for (const [index, status] of (["active", "active", "inactive"] as const).entries()) {
        const [member] = await db.insert(members).values({
          companyName: `Admin Filter Company ${suffix} ${index}`,
          industry: "Testing",
          country: index === 1 ? "China" : "Korea",
          city: "Seoul",
          address: "Test address",
          contactPerson: "Test contact",
          contactEmail: `admin-filter-member-${suffix}-${index}@example.test`,
          membershipLevel: index === 1 ? "premium" : "regular",
          membershipStatus: status,
          isPublic: true,
        }).returning();
        memberIds.push(member.id);
      }

      for (const [index, status] of (["new", "resolved", "new"] as const).entries()) {
        const [inquiry] = await db.insert(inquiries).values({
          category: "membership",
          name: `Filter Contact ${suffix} ${index}`,
          email: `admin-filter-inquiry-${suffix}-${index}@example.test`,
          companyName: `Admin Filter Company ${suffix}`,
          subject: `Filter inquiry ${suffix} ${index}`,
          message: index === 1 ? "different message" : `Matching message ${suffix}`,
          status,
        }).returning();
        inquiryIds.push(inquiry.id);
      }

      for (const [index, category] of (["partner", "sponsor", "partner"] as const).entries()) {
        const [partner] = await db.insert(partners).values({
          name: `Filter Partner ${suffix} ${index}`,
          logo: "https://example.com/logo.png",
          description: index === 1 ? "Other description" : `Matching description ${suffix}`,
          category,
          isActive: index !== 1,
        }).returning();
        partnerIds.push(partner.id);
      }

      for (const [index, category] of (["executives", "directors", "executives"] as const).entries()) {
        const [member] = await db.insert(organizationMembers).values({
          name: `Filter Person ${suffix} ${index}`,
          position: index === 1 ? "Director" : "Officer",
          category,
          description: `Matching description ${suffix}`,
          isActive: true,
        }).returning();
        organizationMemberIds.push(member.id);
      }

      for (const [index, isActive] of ([false, true, true] as const).entries()) {
        const id = `admin-filter-${suffix}-${index}`;
        const [survey] = await db.insert(surveySettings).values({
          id,
          title: `Filter Survey ${suffix} ${index}`,
          description: index === 1 ? "Other introduction" : `Matching introduction ${suffix}`,
          isActive,
          startsAt: null,
          endsAt: null,
        }).returning();
        surveyIds.push(survey.id);
      }

      const memberPage = await storage.getMembers({
        admin: true,
        search: `ADMIN FILTER COMPANY ${suffix}`,
        membershipStatus: "active",
        limit: 1,
        offset: 0,
      });
      assert.equal(memberPage.total, 2);
      assert.equal(memberPage.members.length, 1);

      const inquiryPage = await storage.getInquiries({
        search: suffix,
        status: "new",
        category: "membership",
        limit: 1,
        offset: 1,
      });
      assert.equal(inquiryPage.total, 2);
      assert.equal(inquiryPage.inquiries.length, 1);

      const partnerPage = await storage.getPartners({
        search: suffix,
        category: "partner",
        active: true,
        limit: 1,
        offset: 0,
      });
      assert.equal(partnerPage.total, 2);
      assert.equal(partnerPage.partners.length, 1);

      const organizationPage = await storage.getOrganizationMembers({
        search: suffix,
        categories: ["executives"],
        isActive: true,
        limit: 1,
        offset: 0,
      });
      assert.equal(organizationPage.total, 2);
      assert.equal(organizationPage.members.length, 1);

      const surveyPage = await storage.getSurveySettingsList({
        search: suffix,
        status: "active",
        limit: 1,
        offset: 0,
      });
      assert.equal(surveyPage.total, 2);
      assert.equal(surveyPage.surveys.length, 1);
    } finally {
      await db.delete(surveySettings).where(inArray(surveySettings.id, surveyIds));
      await db.delete(organizationMembers).where(inArray(organizationMembers.id, organizationMemberIds));
      await db.delete(partners).where(inArray(partners.id, partnerIds));
      await db.delete(inquiries).where(inArray(inquiries.id, inquiryIds));
      await db.delete(members).where(inArray(members.id, memberIds));
    }
  },
);

test(
  "event lists include past events while current/upcoming filters keep active events",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const now = Date.now();
    const eventIds: string[] = [];

    const createEvent = async (slug: string, eventDate: Date, endDate: Date) => {
      const [event] = await db
        .insert(posts)
        .values({
          postType: "event",
          status: "published",
          visibility: "public",
          slug: `${slug}-${randomUUID()}`,
          primaryLocale: "ko",
          publishedAt: new Date(now - 60_000),
        })
        .returning();
      eventIds.push(event.id);
      await db.insert(postMeta).values([
        {
          postId: event.id,
          key: "event.eventDate",
          valueTimestamp: eventDate,
        },
        {
          postId: event.id,
          key: "event.endDate",
          valueTimestamp: endDate,
        },
      ]);
      return event;
    };

    const pastEvent = await createEvent(
      "event-list-past",
      new Date(now - 2 * 60 * 60 * 1000),
      new Date(now - 60 * 60 * 1000),
    );
    const currentEvent = await createEvent(
      "event-list-current",
      new Date(now - 60 * 60 * 1000),
      new Date(now + 60 * 60 * 1000),
    );
    const futureEvent = await createEvent(
      "event-list-future",
      new Date(now + 2 * 60 * 60 * 1000),
      new Date(now + 3 * 60 * 60 * 1000),
    );
    const [undatedEvent] = await db
      .insert(posts)
      .values({
        postType: "event",
        status: "published",
        visibility: "public",
        slug: `event-list-undated-${randomUUID()}`,
        primaryLocale: "ko",
        publishedAt: new Date(now - 60_000),
      })
      .returning();
    eventIds.push(undatedEvent.id);

    try {
      const allEvents = await storage.getPosts({
        postType: "event",
        status: "published",
        compact: true,
        limit: 100,
      });
      const allEventIds = new Set(allEvents.posts.map(({ id }) => id));
      assert.equal(allEventIds.has(pastEvent.id), true);
      assert.equal(allEventIds.has(currentEvent.id), true);
      assert.equal(allEventIds.has(futureEvent.id), true);

      const currentAndUpcomingEvents = await storage.getPosts({
        postType: "event",
        status: "published",
        upcoming: true,
        compact: true,
        limit: 100,
      });
      const currentAndUpcomingIds = new Set(currentAndUpcomingEvents.posts.map(({ id }) => id));
      assert.equal(currentAndUpcomingIds.has(pastEvent.id), false);
      assert.equal(currentAndUpcomingIds.has(currentEvent.id), true);
      assert.equal(currentAndUpcomingIds.has(futureEvent.id), true);
      assert.equal(currentAndUpcomingIds.has(undatedEvent.id), false);

      const homepageEvents = await storage.getPosts({
        postType: "event",
        status: "published",
        upcoming: true,
        includeUndated: true,
        compact: true,
        limit: 100,
      });
      const homepageEventIds = homepageEvents.posts.map(({ id }) => id);
      assert.equal(homepageEventIds.includes(pastEvent.id), false);
      assert.equal(homepageEventIds.includes(currentEvent.id), true);
      assert.equal(homepageEventIds.includes(futureEvent.id), true);
      assert.equal(homepageEventIds.includes(undatedEvent.id), true);
      assert.ok(homepageEventIds.indexOf(undatedEvent.id) > homepageEventIds.indexOf(futureEvent.id));
    } finally {
      await db.delete(posts).where(inArray(posts.id, eventIds));
    }
  },
);

