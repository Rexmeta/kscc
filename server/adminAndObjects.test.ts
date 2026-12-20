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

test("managed post actions map to their scoped ACL permissions", () => {
  assert.equal(getPostPermissionKey("news", "read"), "news.read");
  assert.equal(getPostPermissionKey("news", "publish"), "news.publish");
  assert.equal(getPostPermissionKey("event", "create"), "event.create");
  assert.equal(getPostPermissionKey("event", "attendeeManage"), "event.attendee.manage");
  assert.equal(getPostPermissionKey("resource", "create"), "resource.upload");
  assert.equal(getPostPermissionKey("resource", "delete"), "resource.delete");
  assert.equal(getPostPermissionKey("page", "read"), "page.read");
  assert.equal(getPostPermissionKey("page", "update"), "page.update");
  assert.equal(getPostPermissionKey("page", "create"), undefined);
  assert.equal(getPostPermissionKey("page", "delete"), undefined);
  assert.equal(getPostPermissionKey("page", "publish"), undefined);
  assert.equal(getPostPermissionKey("news", "attendeeManage"), undefined);
});

test("admin dashboard route is administrator-only and returns the bounded safe snapshot contract", async () => {
  const [{ registerRoutes }, { storage }] = await Promise.all([
    import("./routes"),
    import("./storage"),
  ]);
  const adminId = randomUUID();
  const memberId = randomUUID();
  const admin = {
    id: adminId,
    email: "dashboard-admin@example.test",
    password: "not-returned",
    name: "Dashboard Admin",
    role: "admin",
    userType: "staff",
    membershipTier: "free",
    isActive: true,
    sessionVersion: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as any;
  const member = {
    ...admin,
    id: memberId,
    email: "dashboard-member@example.test",
    name: "Dashboard Member",
    role: "user",
  } as any;
  const snapshot = {
    stats: {
      totalMembers: 9,
      totalEvents: 8,
      totalNews: 7,
      totalInquiries: 6,
      totalUsers: 12,
      activeUsers: 10,
      inactiveUsers: 2,
      activeMembers: 5,
      pendingMembers: 3,
      inactiveMembers: 1,
      unpublishedNews: 2,
      unpublishedEvents: 1,
      totalContent: 20,
      unpublishedContent: 4,
      upcomingEvents: 6,
      unresolvedInquiries: 4,
    },
    recentInquiries: Array.from({ length: 5 }, (_, index) => ({
      id: randomUUID(),
      subject: `Safe inquiry ${index}`,
      category: "membership",
      status: index === 0 ? "new" : "in_progress",
      createdAt: new Date(Date.UTC(2026, 7, 31, 12, 0, 5 - index)).toISOString(),
    })),
    upcomingEvents: Array.from({ length: 5 }, (_, index) => ({
      id: randomUUID(),
      title: `Upcoming event ${index}`,
      status: index === 0 ? "draft" : "published",
      eventDate: new Date(Date.UTC(2026, 8, 1 + index)).toISOString(),
      location: index === 0 ? null : "Seoul",
    })),
  };
  const originalMethods = {
    getUser: storage.getUser,
    getPostAccessContext: storage.getPostAccessContext,
    getAdminDashboardSnapshot: storage.getAdminDashboardSnapshot,
  };
  const access = {
    userId: adminId,
    isAdmin: true,
    isEditor: false,
    managedPostTypes: new Set(["news", "event", "resource"]),
    canReadMembers: true,
    canReadPremium: true,
  };
  let snapshotCalls = 0;

  storage.getUser = async (id) => id === adminId ? admin : id === memberId ? member : undefined;
  storage.getPostAccessContext = async () => access;
  storage.getAdminDashboardSnapshot = async (receivedAccess) => {
    assert.equal(receivedAccess, access);
    snapshotCalls += 1;
    return snapshot;
  };

  const app = express();
  app.use(express.json());
  const server = await registerRoutes(app);
  const adminToken = issueAuthToken(admin, process.env.SESSION_SECRET!);
  const memberToken = issueAuthToken(member, process.env.SESSION_SECRET!);

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const request = async (token?: string) => {
      const response = await fetch(`${baseUrl}/api/admin/dashboard`, {
        headers: token ? authHeaders(token) : undefined,
      });
      const text = await response.text();
      return {
        status: response.status,
        body: text.startsWith("{") ? JSON.parse(text) : text,
      };
    };

    assert.equal((await request()).status, 401);
    assert.equal((await request(memberToken)).status, 403);
    assert.equal(snapshotCalls, 0);

    const response = await request(adminToken);
    assert.equal(response.status, 200);
    assert.equal(snapshotCalls, 1);
    assert.deepEqual(response.body.stats, snapshot.stats);
    assert.equal(response.body.recentInquiries.length, 5);
    assert.equal(response.body.upcomingEvents.length, 5);
    assert.deepEqual(
      Object.keys(response.body.recentInquiries[0]).sort(),
      ["category", "createdAt", "id", "status", "subject"],
    );
    assert.deepEqual(
      Object.keys(response.body.upcomingEvents[0]).sort(),
      ["eventDate", "id", "location", "status", "title"],
    );
    assert.equal("message" in response.body.recentInquiries[0], false);
    assert.equal("email" in response.body.recentInquiries[0], false);
    assert.equal("phone" in response.body.recentInquiries[0], false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    storage.getUser = originalMethods.getUser;
    storage.getPostAccessContext = originalMethods.getPostAccessContext;
    storage.getAdminDashboardSnapshot = originalMethods.getAdminDashboardSnapshot;
  }
});

test("managed object intents bind the caller and path, and private reads are not reusable", async () => {
  const originalSessionSecret = process.env.SESSION_SECRET;
  const originalPrivateObjectDir = process.env.PRIVATE_OBJECT_DIR;
  process.env.SESSION_SECRET = `object-intent-test-${randomUUID()}`;
  process.env.PRIVATE_OBJECT_DIR = "/test-bucket/.private";

  const service = new ObjectStorageService();
  const ownerId = randomUUID();
  const otherUserId = randomUUID();
  const objectPath = "/objects/uploads/object-intent-test";
  (service as any).createObjectUpload = async () => ({
    uploadURL: "https://upload.example.test/signed",
    objectPath,
  });

  try {
    const upload = await service.createObjectUploadIntent(ownerId);
    assert.equal(service.verifyObjectUploadIntent(upload.uploadIntent, ownerId, objectPath), true);
    assert.equal(service.verifyObjectUploadIntent(upload.uploadIntent, otherUserId, objectPath), false);
    assert.equal(
      service.verifyObjectUploadIntent(upload.uploadIntent, ownerId, "/objects/uploads/another-object"),
      false,
    );

    const expiredIntent = jwt.sign(
      {
        typ: "managed-object-upload",
        sub: ownerId,
        objectPath,
        purpose: "managed-content",
      },
      process.env.SESSION_SECRET,
      { expiresIn: -1 },
    );
    assert.equal(service.verifyObjectUploadIntent(expiredIntent, ownerId, objectPath), false);
      const alternateAlgorithmIntent = jwt.sign(
        {
          typ: "managed-object-upload",
          sub: ownerId,
          objectPath,
          purpose: "managed-content",
        },
        process.env.SESSION_SECRET,
        { algorithm: "HS384", expiresIn: "15m" },
      );
      assert.equal(
        service.verifyObjectUploadIntent(alternateAlgorithmIntent, ownerId, objectPath),
        false,
      );
    assert.equal(canMutateObjectAcl({
      ownerId,
      existingOwner: ownerId,
      hasValidUploadIntent: true,
      canEditLinkedPost: false,
    }), true);
    assert.equal(canMutateObjectAcl({
      ownerId: otherUserId,
      existingOwner: ownerId,
      hasValidUploadIntent: true,
      canEditLinkedPost: false,
    }), false);
    assert.equal(canMutateObjectAcl({
      ownerId: otherUserId,
      existingOwner: ownerId,
      hasValidUploadIntent: false,
      canEditLinkedPost: true,
    }), true);
    assert.equal(canMutateObjectAcl({
      ownerId: otherUserId,
      hasValidUploadIntent: false,
      canEditLinkedPost: true,
    }), false);

    assert.throws(
      () => service.normalizeObjectEntityPath("/objects/../claimed"),
      /Invalid managed object path/,
    );
    assert.throws(
      () => service.normalizeObjectEntityPath("/objects/uploads/%2E%2E/claimed"),
      /Invalid managed object path/,
    );
    assert.throws(
      () => service.normalizeObjectEntityPath("https://storage.googleapis.com/other-bucket/object"),
      /Invalid managed object path/,
    );

    const policyFor = (visibility: "public" | "private") => JSON.stringify({
      owner: ownerId,
      visibility,
    });
    const makeFile = (visibility: "public" | "private") => ({
      name: "test-bucket/.private/uploads/object-intent-test",
      exists: async () => [true],
      getMetadata: async () => [{
        size: "0",
        contentType: "text/plain",
        metadata: { "custom:aclPolicy": policyFor(visibility) },
      }],
      createReadStream: () => new PassThrough(),
    });

    const privateFile = makeFile("private") as any;
    assert.equal(await canAccessObject({
      userId: undefined,
      objectFile: privateFile,
      requestedPermission: ObjectPermission.READ,
    }), false);
    assert.equal(await canAccessObject({
      userId: ownerId,
      objectFile: privateFile,
      requestedPermission: ObjectPermission.READ,
    }), true);

    const privateResponse = new PassThrough() as any;
    privateResponse.headersSent = false;
    privateResponse.set = (headers: Record<string, string>) => {
      privateResponse.responseHeaders = headers;
    };
    await service.downloadObject(privateFile, privateResponse);
    assert.equal(privateResponse.responseHeaders["Cache-Control"], "private, no-store");
    assert.equal(privateResponse.responseHeaders["Vary"], "Cookie");
    assert.equal(privateResponse.responseHeaders["Pragma"], "no-cache");

    const publicFile = makeFile("public") as any;
    assert.equal(await canAccessObject({
      userId: undefined,
      objectFile: publicFile,
      requestedPermission: ObjectPermission.READ,
    }), true);
    const publicResponse = new PassThrough() as any;
    publicResponse.headersSent = false;
    publicResponse.set = (headers: Record<string, string>) => {
      publicResponse.responseHeaders = headers;
    };
    await service.downloadObject(publicFile, publicResponse);
    assert.equal(publicResponse.responseHeaders["Cache-Control"], "public, max-age=3600");
    assert.equal(publicResponse.responseHeaders["Vary"], undefined);
  } finally {
    if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSessionSecret;
    if (originalPrivateObjectDir === undefined) delete process.env.PRIVATE_OBJECT_DIR;
    else process.env.PRIVATE_OBJECT_DIR = originalPrivateObjectDir;
  }
});

test(
  "object ACL routes reject anonymous, cross-user, expired-intent, and namespace takeover attempts",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const suffix = randomUUID();
    const ownerId = randomUUID();
    const crossUserId = randomUUID();
    const linkedObjectPath = "/objects/uploads/acl-route-linked";
    const unlinkedObjectPath = "/objects/uploads/acl-route-unlinked";
    const secret = process.env.SESSION_SECRET;
    assert.ok(secret, "SESSION_SECRET must be set for route tests");

    const [tier] = await db
      .select()
      .from(tiers)
      .where(eq(tiers.code, "MEMBER"))
      .limit(1);
    const [uploadPermission] = await db
      .select()
      .from(permissions)
      .where(eq(permissions.key, "resource.upload"))
      .limit(1);
    const [updatePermission] = await db
      .select()
      .from(permissions)
      .where(eq(permissions.key, "resource.update"))
      .limit(1);
    assert.ok(tier, "ACL seed must include the MEMBER tier");
    assert.ok(uploadPermission, "ACL seed must include resource.upload");
    assert.ok(updatePermission, "ACL seed must include resource.update");

    const [editorRole] = await db.insert(roles).values({
      code: `acl-route-editor-${suffix}`,
      name: "Object ACL route regression editor",
    }).returning();
    await db.insert(rolePermissions).values([
      { roleId: editorRole.id, permissionId: uploadPermission.id },
      { roleId: editorRole.id, permissionId: updatePermission.id },
    ]);
    const operator = await storage.createUser({
      email: `acl-route-editor-${suffix}@example.test`,
      password: "test-password",
      name: "Object ACL route editor",
      role: "operator",
      userType: "staff",
    });
    const [membership] = await db.insert(userMemberships).values({
      userId: operator.id,
      tierId: tier.id,
      roleId: editorRole.id,
    }).returning();

    const crossUser = {
      ...operator,
      id: crossUserId,
      email: `acl-route-cross-user-${suffix}@example.test`,
      role: "user",
    } as any;
    const linkedPost = {
      id: randomUUID(),
      postType: "resource",
      status: "draft",
      visibility: "public",
      publishedAt: null,
      expiresAt: null,
    } as any;
    const aclPolicy = {
      owner: ownerId,
      visibility: "private" as const,
    };
    const fakeObjectFile = { name: "test-bucket/.private/uploads/acl-route" } as any;
    const editorAccess = {
      userId: operator.id,
      isAdmin: false,
      isEditor: true,
      managedPostTypes: new Set(["resource"]),
      canReadMembers: false,
      canReadPremium: false,
    };
    let appliedPolicy: any;
    let server: import("node:http").Server | undefined;

    const originalStorageMethods = {
      getUser: storage.getUser,
      getPostByObjectPath: storage.getPostByObjectPath,
      getPostAccessContext: storage.getPostAccessContext,
    };
    const originalObjectStorageMethods = {
      getObjectEntityFile: ObjectStorageService.prototype.getObjectEntityFile,
      getObjectEntityAclPolicy: ObjectStorageService.prototype.getObjectEntityAclPolicy,
      canAccessObjectEntity: ObjectStorageService.prototype.canAccessObjectEntity,
      trySetObjectEntityAclPolicy: ObjectStorageService.prototype.trySetObjectEntityAclPolicy,
      downloadObject: ObjectStorageService.prototype.downloadObject,
    };

    try {
      storage.getUser = async (id) => {
        if (id === operator.id) return operator;
        if (id === crossUser.id) return crossUser;
        return undefined;
      };
      storage.getPostByObjectPath = async (objectPath) =>
        objectPath === linkedObjectPath ? linkedPost : undefined;
      storage.getPostAccessContext = async () => editorAccess;

      (ObjectStorageService.prototype as any).getObjectEntityFile = async () =>
        fakeObjectFile;
      (ObjectStorageService.prototype as any).getObjectEntityAclPolicy = async () =>
        aclPolicy;
      (ObjectStorageService.prototype as any).canAccessObjectEntity = async ({
        userId,
      }: { userId?: string }) => userId === ownerId;
      (ObjectStorageService.prototype as any).trySetObjectEntityAclPolicy = async (
        _rawPath: string,
        nextPolicy: unknown,
      ) => {
        appliedPolicy = nextPolicy;
        return linkedObjectPath;
      };
      (ObjectStorageService.prototype as any).downloadObject = async (
        _file: unknown,
        res: import("express").Response,
        _cacheTtlSec: number,
        options: { publicCache?: boolean } = {},
      ) => {
        res.set(
          "Cache-Control",
          options.publicCache ? "public, max-age=3600" : "private, no-store",
        );
        res.status(200).end();
      };

      const [{ registerRoutes }] = await Promise.all([import("./routes")]);
      const app = express();
      app.use(express.json());
      server = await registerRoutes(app);
      await new Promise<void>((resolve, reject) => {
        server!.once("error", reject);
        server!.listen(0, resolve);
      });
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const baseUrl = `http://127.0.0.1:${address.port}`;
      const operatorToken = issueAuthToken(operator, secret);
      const crossUserToken = issueAuthToken(crossUser, secret);

      const request = async (
        path: string,
        options: { token?: string; method?: string; body?: unknown } = {},
      ) => {
        const response = await fetch(`${baseUrl}${path}`, {
          method: options.method ?? "GET",
          headers: {
            ...(options.token ? authHeaders(options.token) : { "Sec-Fetch-Site": "same-origin" }),
            ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        });
        // Consume and discard every response body so this helper never logs
        // or returns object contents.
        await response.arrayBuffer();
        return {
          status: response.status,
          cacheControl: response.headers.get("cache-control"),
        };
      };

      const anonymousRead = await request("/objects/uploads/acl-route-unlinked");
      assert.deepEqual(anonymousRead, { status: 403, cacheControl: null });

      const crossUserRead = await request(
        "/objects/uploads/acl-route-unlinked",
        { token: crossUserToken },
      );
      assert.deepEqual(crossUserRead, {
        status: 403,
        cacheControl: "private, no-store",
      });

      const linkedEditorRead = await request(
        "/objects/uploads/acl-route-linked",
        { token: operatorToken },
      );
      assert.deepEqual(linkedEditorRead, {
        status: 200,
        cacheControl: "private, no-store",
      });

      const ownerIntent = jwt.sign(
        {
          typ: "managed-object-upload",
          sub: ownerId,
          objectPath: unlinkedObjectPath,
          purpose: "managed-content",
        },
        secret,
        { expiresIn: "15m" },
      );
      const crossUserTakeover = await request("/api/images", {
        token: operatorToken,
        method: "PUT",
        body: {
          imageURL: unlinkedObjectPath,
          visibility: "public",
          uploadIntent: ownerIntent,
        },
      });
      assert.deepEqual(crossUserTakeover, {
        status: 403,
        cacheControl: "private, no-store",
      });

      const linkedEditorUpdate = await request("/api/images", {
        token: operatorToken,
        method: "PUT",
        body: {
          imageURL: linkedObjectPath,
          visibility: "public",
        },
      });
      assert.deepEqual(linkedEditorUpdate, {
        status: 200,
        cacheControl: "private, no-store",
      });
      assert.equal(appliedPolicy.owner, ownerId);
      assert.equal(appliedPolicy.visibility, "public");

      const expiredIntent = jwt.sign(
        {
          typ: "managed-object-upload",
          sub: operator.id,
          objectPath: unlinkedObjectPath,
          purpose: "managed-content",
        },
        secret,
        { expiresIn: -1 },
      );
      const expiredIntentUpdate = await request("/api/images", {
        token: operatorToken,
        method: "PUT",
        body: {
          imageURL: unlinkedObjectPath,
          visibility: "public",
          uploadIntent: expiredIntent,
        },
      });
      assert.deepEqual(expiredIntentUpdate, {
        status: 403,
        cacheControl: "private, no-store",
      });

      const invalidNamespaceUpdate = await request("/api/images", {
        token: operatorToken,
        method: "PUT",
        body: {
          imageURL: "/objects/../acl-route-takeover",
          visibility: "public",
        },
      });
      assert.deepEqual(invalidNamespaceUpdate, {
        status: 400,
        cacheControl: "private, no-store",
      });
    } finally {
      if (server) {
        await new Promise<void>((resolve) => server!.close(() => resolve()));
      }
      storage.getUser = originalStorageMethods.getUser;
      storage.getPostByObjectPath = originalStorageMethods.getPostByObjectPath;
      storage.getPostAccessContext = originalStorageMethods.getPostAccessContext;
      (ObjectStorageService.prototype as any).getObjectEntityFile =
        originalObjectStorageMethods.getObjectEntityFile;
      (ObjectStorageService.prototype as any).getObjectEntityAclPolicy =
        originalObjectStorageMethods.getObjectEntityAclPolicy;
      (ObjectStorageService.prototype as any).canAccessObjectEntity =
        originalObjectStorageMethods.canAccessObjectEntity;
      (ObjectStorageService.prototype as any).trySetObjectEntityAclPolicy =
        originalObjectStorageMethods.trySetObjectEntityAclPolicy;
      (ObjectStorageService.prototype as any).downloadObject =
        originalObjectStorageMethods.downloadObject;
      await db.delete(userMemberships).where(eq(userMemberships.id, membership.id));
      await db.delete(rolePermissions).where(eq(rolePermissions.roleId, editorRole.id));
      await db.delete(users).where(eq(users.id, operator.id));
      await db.delete(roles).where(eq(roles.id, editorRole.id));
    }
  },
);

