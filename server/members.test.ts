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

test(
  "member lifecycle and ownership boundaries are enforced by member routes",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const originalSessionSecret = process.env.SESSION_SECRET;
    if (!process.env.SESSION_SECRET) {
      process.env.SESSION_SECRET = `member-lifecycle-test-${randomUUID()}`;
    }
    const suffix = randomUUID();
    const createdMemberIds: string[] = [];

    const owner = await storage.createUser({
      email: `member-owner-${suffix}@example.test`,
      password: "test-password",
      name: "Member Owner",
      userType: "company",
    });
    const otherOwner = await storage.createUser({
      email: `member-other-${suffix}@example.test`,
      password: "test-password",
      name: "Other Member Owner",
      userType: "company",
    });
    const [{ registerRoutes }] = await Promise.all([import("./routes")]);
    const admin = await storage.createUser({
      email: `member-admin-${suffix}@example.test`,
      password: "test-password",
      name: "Member Lifecycle Admin",
      role: "admin",
      userType: "staff",
    });
    const operator = await storage.createUser({
      email: `member-operator-${suffix}@example.test`,
      password: "test-password",
      name: "Member Lifecycle Operator",
      role: "operator",
      userType: "staff",
    });
    await storage.updateUserAuthorization(operator.id, {}, "operator");

    const createMember = async (options: {
      ownerId?: string;
      status?: "pending" | "active" | "inactive";
      isPublic?: boolean;
      level?: "regular" | "premium" | "sponsor";
    }) => {
      const [member] = await db.insert(members).values({
        userId: options.ownerId,
        companyName: `Lifecycle Company ${randomUUID()}`,
        industry: "Testing",
        country: "Korea",
        city: "Seoul",
        address: "Test address",
        contactPerson: "Test contact",
        contactEmail: `contact-${randomUUID()}@example.test`,
        membershipStatus: options.status || "active",
        membershipLevel: options.level || "regular",
        isPublic: options.isPublic ?? true,
      }).returning();
      createdMemberIds.push(member.id);
      return member;
    };

    const publicMember = await createMember({ ownerId: owner.id });
    const privateMember = await createMember({ isPublic: false });
    const pendingMember = await createMember({ status: "pending", isPublic: true });

    const app = express();
    app.use(express.json());
    const server = await registerRoutes(app);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, resolve);
      });
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const baseUrl = `http://127.0.0.1:${address.port}`;
      const csrfToken = randomUUID();
      const request = async (
        path: string,
        options: { token?: string; method?: string; body?: unknown } = {},
      ) => {
        const response = await fetch(`${baseUrl}${path}`, {
          method: options.method,
          headers: {
            ...(options.token ? {
              Cookie: `auth_session=${encodeURIComponent(options.token)}; csrf_token=${csrfToken}`,
              Origin: baseUrl,
              "x-csrf-token": csrfToken,
            } : {}),
            ...(options.body ? { "Content-Type": "application/json" } : {}),
          },
          body: options.body ? JSON.stringify(options.body) : undefined,
        });
        return { status: response.status, body: await response.json() };
      };

      const ownerToken = issueAuthToken(owner, process.env.SESSION_SECRET!);
      const otherOwnerToken = issueAuthToken(otherOwner, process.env.SESSION_SECRET!);
      const adminToken = issueAuthToken(admin, process.env.SESSION_SECRET!);
      const operatorToken = issueAuthToken(operator, process.env.SESSION_SECRET!);
      const newProfile = {
        companyName: "Self Registered Company",
        industry: "Testing",
        country: "Korea",
        city: "Seoul",
        address: "Self registration address",
        contactPerson: "New Owner",
        contactEmail: `new-contact-${suffix}@example.test`,
      };

      const ownProfile = await request("/api/members/me", { token: ownerToken });
      assert.equal(ownProfile.status, 200);
      assert.equal(ownProfile.body.id, publicMember.id);
      assert.equal(ownProfile.body.companyName, publicMember.companyName);
      assert.equal("userId" in ownProfile.body, false);
      assert.equal("isPublic" in ownProfile.body, false);

      const acceptedCreate = await request("/api/members", {
        token: otherOwnerToken,
        method: "POST",
        body: newProfile,
      });
      assert.equal(acceptedCreate.status, 201);
      assert.equal("userId" in acceptedCreate.body, false);
      assert.equal(acceptedCreate.body.membershipStatus, "pending");
      assert.equal("isPublic" in acceptedCreate.body, false);
      createdMemberIds.push(acceptedCreate.body.id);

      const rejectedCreate = await request("/api/members", {
        token: otherOwnerToken,
        method: "POST",
        body: newProfile,
      });
      assert.equal(rejectedCreate.status, 400);

      const publicList = await request("/api/members?search=Lifecycle%20Company");
      assert.equal(publicList.status, 200);
      assert.ok(publicList.body.members.some((member: any) => member.id === publicMember.id));
      assert.equal(
        publicList.body.members.some((member: any) => member.id === privateMember.id),
        false,
      );

      const publicDetail = await request(`/api/members/${publicMember.id}`);
      assert.equal(publicDetail.status, 200);
      const privateDetail = await request(`/api/members/${privateMember.id}`);
      assert.equal(privateDetail.status, 404);
      const pendingDetail = await request(`/api/members/${pendingMember.id}`);
      assert.equal(pendingDetail.status, 404);

      const ownerUpdate = await request(`/api/members/${publicMember.id}`, {
        token: ownerToken,
        method: "PUT",
        body: {
          companyName: "Updated Company",
          representativeServices: "Updated consulting services",
        },
      });
      assert.equal(ownerUpdate.status, 200);
      assert.equal(ownerUpdate.body.companyName, "Updated Company");
      assert.equal(ownerUpdate.body.representativeServices, "Updated consulting services");

      const ownerLifecycleUpdate = await request(`/api/members/${publicMember.id}`, {
        token: ownerToken,
        method: "PUT",
        body: { isPublic: false },
      });
      assert.equal(ownerLifecycleUpdate.status, 400);

      const takeover = await request(`/api/members/${privateMember.id}`, {
        token: otherOwnerToken,
        method: "PUT",
        body: { companyName: "Taken Over Company" },
      });
      assert.equal(takeover.status, 403);

      const ownerAdminUpdate = await request(`/api/admin/members/${publicMember.id}`, {
        token: ownerToken,
        method: "PUT",
        body: { membershipStatus: "inactive" },
      });
      assert.equal(ownerAdminUpdate.status, 403);

      const adminUpdate = await request(`/api/admin/members/${pendingMember.id}`, {
        token: adminToken,
        method: "PUT",
        body: {
          membershipStatus: "active",
          membershipLevel: "premium",
          isPublic: true,
        },
      });
      assert.equal(adminUpdate.status, 200);
      assert.equal(adminUpdate.body.membershipStatus, "active");
      assert.equal(adminUpdate.body.membershipLevel, "premium");

      const operatorCreate = await request("/api/admin/members", {
        token: operatorToken,
        method: "POST",
        body: {
          ...newProfile,
          companyName: "Operator Created Company",
          contactEmail: `operator-created-${suffix}@example.test`,
          membershipLevel: "regular",
          membershipStatus: "active",
          isPublic: true,
        },
      });
      assert.equal(operatorCreate.status, 201);
      assert.equal("userId" in operatorCreate.body, false);
      assert.equal(operatorCreate.body.membershipStatus, "active");
      createdMemberIds.push(operatorCreate.body.id);

      const rejectedAdminCreate = await request("/api/admin/members", {
        token: ownerToken,
        method: "POST",
        body: {
          ...newProfile,
          companyName: "Unauthorized Admin Company",
          contactEmail: `unauthorized-admin-${suffix}@example.test`,
          membershipLevel: "regular",
          membershipStatus: "active",
          isPublic: true,
        },
      });
      assert.equal(rejectedAdminCreate.status, 403);

      const operatorList = await request("/api/admin/members", { token: operatorToken });
      assert.equal(operatorList.status, 200);
      assert.ok(operatorList.body.members.some((member: any) => member.id === pendingMember.id));
      assert.ok(operatorList.body.members.some((member: any) => member.id === operatorCreate.body.id));

      const operatorUpdate = await request(`/api/admin/members/${pendingMember.id}`, {
        token: operatorToken,
        method: "PUT",
        body: { membershipStatus: "inactive" },
      });
      assert.equal(operatorUpdate.status, 200);
      assert.equal(operatorUpdate.body.membershipStatus, "inactive");

      const operatorDeleteTarget = await createMember({});
      const operatorDelete = await request(`/api/members/${operatorDeleteTarget.id}`, {
        token: operatorToken,
        method: "DELETE",
      });
      assert.equal(operatorDelete.status, 200);

      const nowPublic = await request(`/api/members/${pendingMember.id}`);
      assert.equal(nowPublic.status, 404);

      const adminList = await request("/api/admin/members", { token: adminToken });
      assert.equal(adminList.status, 200);
      assert.ok(adminList.body.members.some((member: any) => member.id === pendingMember.id));
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()),
      );
      await db.delete(members).where(inArray(members.id, createdMemberIds));
      await db.delete(members).where(inArray(members.userId, [owner.id, otherOwner.id, admin.id, operator.id]));
      await db.delete(users).where(inArray(users.id, [owner.id, otherOwner.id, admin.id, operator.id]));
      if (originalSessionSecret === undefined) {
        delete process.env.SESSION_SECRET;
      } else {
        process.env.SESSION_SECRET = originalSessionSecret;
      }
    }
  },
);

test("brochure downloads follow current member visibility without exposing storage details", async () => {
  const originalSessionSecret = process.env.SESSION_SECRET;
  const secret = originalSessionSecret || `brochure-route-test-${randomUUID()}`;
  process.env.SESSION_SECRET = secret;

  const userId = randomUUID();
  const brochurePath = `/objects/uploads/private/${randomUUID()}`;
  const membersById = new Map<string, any>();
  const makeMember = (options: {
    status: "active" | "inactive";
    isPublic: boolean;
  }) => {
    const id = randomUUID();
    const member = {
      id,
      userId,
      membershipStatus: options.status,
      isPublic: options.isPublic,
      companyBrochureUrl: brochurePath,
      productBrochureUrl: null,
    };
    membersById.set(id, member);
    return member;
  };
  const publicMember = makeMember({ status: "active", isPublic: true });
  const privateMember = makeMember({ status: "active", isPublic: false });
  const inactiveMember = makeMember({ status: "inactive", isPublic: true });

  const originalStorageMethods = {
    getUser: storage.getUser,
    getMember: storage.getMember,
  };
  const originalObjectStorageMethods = {
    normalizeObjectEntityPath: ObjectStorageService.prototype.normalizeObjectEntityPath,
    getObjectEntityFile: ObjectStorageService.prototype.getObjectEntityFile,
    getObjectEntityAclPolicy: ObjectStorageService.prototype.getObjectEntityAclPolicy,
    downloadObject: ObjectStorageService.prototype.downloadObject,
  };
  const objectStorageCalls: string[] = [];
  let downloadedObject: unknown;
  let server: import("node:http").Server | undefined;

  try {
    storage.getUser = async (id) => id === userId
      ? ({
        id: userId,
        role: "user",
        isActive: true,
        sessionVersion: 0,
      } as any)
      : undefined;
    storage.getMember = async (id) => membersById.get(id);
    (ObjectStorageService.prototype as any).normalizeObjectEntityPath = (path: string) => path;
    (ObjectStorageService.prototype as any).getObjectEntityFile = async (path: string) => {
      objectStorageCalls.push(`file:${path}`);
      return { name: path };
    };
    (ObjectStorageService.prototype as any).getObjectEntityAclPolicy = async (file: { name: string }) => {
      objectStorageCalls.push(`policy:${file.name}`);
      return { owner: userId, visibility: "private" };
    };
    (ObjectStorageService.prototype as any).downloadObject = async (
      file: unknown,
      res: import("express").Response,
      _cacheTtlSec: number,
      options: { publicCache?: boolean } = {},
    ) => {
      downloadedObject = file;
      res.set("Cache-Control", options.publicCache ? "public, max-age=3600" : "private, no-store");
      res.status(200).type("application/pdf").send(Buffer.from("brochure"));
    };

    const { registerRoutes } = await import("./routes");
    const app = express();
    server = await registerRoutes(app);
    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(0, resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const token = issueAuthToken({ id: userId, sessionVersion: 0 }, secret);
    const request = async (memberId: string) => {
      const response = await fetch(`${baseUrl}/api/members/${memberId}/brochures/company`, {
        headers: {
          Cookie: `auth_session=${encodeURIComponent(token)}`,
        },
      });
      return {
        status: response.status,
        body: await response.text(),
        cacheControl: response.headers.get("cache-control"),
      };
    };

    const publicDownload = await request(publicMember.id);
    assert.equal(publicDownload.status, 200);
    assert.equal(publicDownload.body, "brochure");
    assert.equal(publicDownload.cacheControl, "private, no-store");
    assert.deepEqual(objectStorageCalls, [
      `file:${brochurePath}`,
      `policy:${brochurePath}`,
    ]);
    assert.deepEqual(downloadedObject, { name: brochurePath });

    objectStorageCalls.length = 0;
    downloadedObject = undefined;
    for (const hiddenMember of [privateMember, inactiveMember]) {
      const deniedDownload = await request(hiddenMember.id);
      assert.equal(deniedDownload.status, 404);
      assert.equal(deniedDownload.body.includes(brochurePath), false);
      assert.equal(deniedDownload.body.includes("private"), false);
      assert.equal(deniedDownload.body.includes("uploads"), false);
    }
    assert.deepEqual(objectStorageCalls, []);
    assert.equal(downloadedObject, undefined);
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    storage.getUser = originalStorageMethods.getUser;
    storage.getMember = originalStorageMethods.getMember;
    (ObjectStorageService.prototype as any).normalizeObjectEntityPath =
      originalObjectStorageMethods.normalizeObjectEntityPath;
    (ObjectStorageService.prototype as any).getObjectEntityFile =
      originalObjectStorageMethods.getObjectEntityFile;
    (ObjectStorageService.prototype as any).getObjectEntityAclPolicy =
      originalObjectStorageMethods.getObjectEntityAclPolicy;
    (ObjectStorageService.prototype as any).downloadObject =
      originalObjectStorageMethods.downloadObject;
    if (originalSessionSecret === undefined) {
      delete process.env.SESSION_SECRET;
    } else {
      process.env.SESSION_SECRET = originalSessionSecret;
    }
  }
});

