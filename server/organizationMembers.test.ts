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
  "organization member endpoints keep inactive records private",
  { skip: !databaseAvailable },
  async () => {
    const originalSessionSecret = process.env.SESSION_SECRET;
    if (!process.env.SESSION_SECRET) {
      process.env.SESSION_SECRET = `organization-member-test-${randomUUID()}`;
    }
    const [{ registerRoutes }, { storage }] = await Promise.all([
      import("./routes"),
      import("./storage"),
    ]);
    const activeMember = {
      id: randomUUID(),
      name: "Active Executive",
      position: "Executive",
      category: "executives",
      isActive: true,
    };
    const inactiveMember = {
      id: randomUUID(),
      name: "Retired Executive",
      position: "Executive",
      category: "executives",
      isActive: false,
    };
    const adminUserId = randomUUID();
    const originalGetUser = storage.getUser;
    const originalGetOrganizationMembers = storage.getOrganizationMembers;
    const originalGetOrganizationMember = storage.getOrganizationMember;
    const originalCreateOrganizationMember = storage.createOrganizationMember;
    const originalUpdateOrganizationMember = storage.updateOrganizationMember;
    const originalReorderOrganizationMembers = storage.reorderOrganizationMembers;
    const secretaryMemberId = randomUUID();

    storage.getUser = async (id) =>
      id === adminUserId
        ? ({
            id: adminUserId,
            email: "organization-admin@example.test",
            name: "Organization Admin",
            role: "admin",
            userType: "staff",
            membershipTier: "free",
            isActive: true,
          } as any)
        : undefined;
    storage.getOrganizationMembers = async (filters) => {
      const result = filters?.isActive === true
        ? [activeMember as any]
        : [activeMember as any, inactiveMember as any];
      return { members: result, total: result.length };
    };
    storage.getOrganizationMember = async (id) => {
      if (id === activeMember.id) return activeMember as any;
      if (id === inactiveMember.id) return inactiveMember as any;
      return undefined;
    };
    storage.createOrganizationMember = async (member) => ({
      ...member,
      id: secretaryMemberId,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);
    storage.updateOrganizationMember = async (id, updates) => ({
      ...(id === activeMember.id ? activeMember : inactiveMember),
      ...updates,
      id,
      updatedAt: new Date(),
    } as any);
    storage.reorderOrganizationMembers = async (category, memberIds) => {
      assert.equal(category, "secretary_office");
      assert.deepEqual(memberIds, [secretaryMemberId]);
      return [{
        ...activeMember,
        id: secretaryMemberId,
        category,
      }] as any;
    };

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
      const adminToken = issueAuthToken({ id: adminUserId, sessionVersion: 0 }, process.env.SESSION_SECRET!);
      const request = async (
        path: string,
        options: { token?: string; method?: string; body?: unknown } = {},
      ) => {
        const response = await fetch(`${baseUrl}${path}`, {
          method: options.method,
          headers: {
            ...(options.token ? authHeaders(options.token) : { "Sec-Fetch-Site": "same-origin" }),
            ...(options.body ? { "Content-Type": "application/json" } : {}),
          },
          body: options.body ? JSON.stringify(options.body) : undefined,
        });
        return { status: response.status, body: await response.json() };
      };

      const publicList = await request("/api/organization-members?isActive=true");
      assert.equal(publicList.status, 200);
      assert.deepEqual(publicList.body.members.map((member: any) => member.id), [activeMember.id]);
      assert.equal(publicList.body.total, 1);
      assert.equal(publicList.body.page, 1);
      assert.equal(publicList.body.totalPages, 1);

      const inactiveListAttempt = await request("/api/organization-members?isActive=false");
      assert.equal(inactiveListAttempt.status, 403);

      const invalidFilter = await request("/api/organization-members?isActive=all");
      assert.equal(invalidFilter.status, 400);

      const invalidCategory = await request(
        "/api/organization-members?category=unknown_category",
      );
      assert.equal(invalidCategory.status, 400);

      const publicActiveDetail = await request(`/api/organization-members/${activeMember.id}`);
      assert.equal(publicActiveDetail.status, 200);
      assert.equal(publicActiveDetail.body.id, activeMember.id);

      const publicInactiveDetail = await request(`/api/organization-members/${inactiveMember.id}`);
      assert.equal(publicInactiveDetail.status, 404);

      const invalidId = await request("/api/organization-members/not-a-uuid");
      assert.equal(invalidId.status, 400);

      const adminList = await request("/api/organization-members?isActive=false", {
        token: adminToken,
      });
      assert.equal(adminList.status, 200);
      assert.deepEqual(
        adminList.body.members.map((member: any) => member.id),
        [activeMember.id, inactiveMember.id],
      );

      const adminInactiveDetail = await request(
        `/api/organization-members/${inactiveMember.id}`,
        { token: adminToken },
      );
      assert.equal(adminInactiveDetail.status, 200);
      assert.equal(adminInactiveDetail.body.id, inactiveMember.id);

      const secretaryData = {
        name: "Secretary Office Member",
        position: "Secretary",
        category: "secretary_office",
        isActive: true,
      };
      const createdSecretary = await request("/api/organization-members", {
        token: adminToken,
        method: "POST",
        body: secretaryData,
      });
      assert.equal(createdSecretary.status, 201, JSON.stringify(createdSecretary.body));
      assert.equal(createdSecretary.body.category, "secretary_office");

      const updatedSecretary = await request(`/api/organization-members/${activeMember.id}`, {
        token: adminToken,
        method: "PUT",
        body: { category: "secretary_office" },
      });
      assert.equal(updatedSecretary.status, 200);
      assert.equal(updatedSecretary.body.category, "secretary_office");

      const reorderedSecretary = await request("/api/organization-members/reorder", {
        token: adminToken,
        method: "PUT",
        body: {
          category: "secretary_office",
          memberIds: [secretaryMemberId],
        },
      });
      assert.equal(reorderedSecretary.status, 200);
      assert.equal(reorderedSecretary.body[0].category, "secretary_office");

      assert.equal(
        (await request("/api/organization-members", {
          token: adminToken,
          method: "POST",
          body: { ...secretaryData, category: "unknown_category" },
        })).status,
        400,
      );
      assert.equal(
        (await request(`/api/organization-members/${activeMember.id}`, {
          token: adminToken,
          method: "PUT",
          body: { category: "unknown_category" },
        })).status,
        400,
      );
    } finally {
      storage.getUser = originalGetUser;
      storage.getOrganizationMembers = originalGetOrganizationMembers;
      storage.getOrganizationMember = originalGetOrganizationMember;
      storage.createOrganizationMember = originalCreateOrganizationMember;
      storage.updateOrganizationMember = originalUpdateOrganizationMember;
      storage.reorderOrganizationMembers = originalReorderOrganizationMembers;
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      if (originalSessionSecret === undefined) {
        delete process.env.SESSION_SECRET;
      } else {
        process.env.SESSION_SECRET = originalSessionSecret;
      }
    }
  },
);

test(
  "executive organization permissions scope operator management",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const originalSessionSecret = process.env.SESSION_SECRET;
    if (!process.env.SESSION_SECRET) {
      process.env.SESSION_SECRET = `executive-permission-test-${randomUUID()}`;
    }
    const suffix = randomUUID();
    const [operator] = await Promise.all([
      storage.createUser({
        email: `executive-operator-${suffix}@example.test`,
        password: "test-password",
        name: "Executive Operator",
        role: "operator",
        userType: "staff",
      }),
      storage.createUser({
        email: `executive-no-permission-${suffix}@example.test`,
        password: "test-password",
        name: "Unprivileged Operator",
        role: "operator",
        userType: "staff",
      }),
      storage.createUser({
        email: `executive-member-${suffix}@example.test`,
        password: "test-password",
        name: "Regular Member",
        role: "user",
        userType: "staff",
      }),
    ]);
    const noPermissionOperator = await storage.getUserByEmail(`executive-no-permission-${suffix}@example.test`);
    const regularMember = await storage.getUserByEmail(`executive-member-${suffix}@example.test`);
    const [tier] = await db.insert(tiers).values({
      code: `executive-test-tier-${suffix}`,
      name: "Executive Permission Test Tier",
    }).returning();
    const [role] = await db.insert(roles).values({
      code: `executive-test-role-${suffix}`,
      name: "Executive Permission Test Role",
    }).returning();
    const permissionIds: string[] = [];
    for (const [key, action] of [
      ["organization.executives.read", "read"],
      ["organization.executives.create", "create"],
      ["organization.executives.update", "update"],
    ] as const) {
      await db.insert(permissions).values({
        key,
        resource: "organization.executives",
        action,
        description: "Executive organization permission regression test",
      }).onConflictDoNothing();
      const [permission] = await db
        .select({ id: permissions.id })
        .from(permissions)
        .where(eq(permissions.key, key))
        .limit(1);
      assert.ok(permission);
      permissionIds.push(permission.id);
    }
    const [membership] = await db.insert(userMemberships).values({
      userId: operator.id,
      tierId: tier.id,
      roleId: role.id,
      expiresAt: new Date(Date.now() + 60_000),
    }).returning();
    await db.insert(rolePermissions).values(
      permissionIds.map((permissionId) => ({
        roleId: role.id,
        permissionId,
      })),
    );

    const activeExecutive = {
      id: randomUUID(),
      name: "Active Executive",
      position: "President",
      category: "executives",
      isActive: true,
    };
    const inactiveExecutive = {
      id: randomUUID(),
      name: "Inactive Executive",
      position: "President",
      category: "executives",
      isActive: false,
    };
    const vicePresident = {
      id: randomUUID(),
      name: "Vice President",
      position: "Vice President",
      category: "vicepresidents",
      isActive: true,
    };
    const otherCategoryMember = {
      id: randomUUID(),
      name: "Secretariat Member",
      position: "Secretary",
      category: "secretariat",
      isActive: true,
    };
    const originalGetOrganizationMembers = storage.getOrganizationMembers;
    const originalGetOrganizationMember = storage.getOrganizationMember;
    const originalCreateOrganizationMember = storage.createOrganizationMember;
    const originalUpdateOrganizationMember = storage.updateOrganizationMember;
    const originalReorderOrganizationMembers = storage.reorderOrganizationMembers;
    storage.getOrganizationMembers = async (filters) => {
      if (filters?.category === "executives") {
        const members = filters?.isActive === true
          ? [activeExecutive as any]
          : [activeExecutive as any, inactiveExecutive as any];
        return { members, total: members.length };
      }
      if (!filters?.category) {
        const members = filters?.categories
          ? [activeExecutive as any, inactiveExecutive as any, vicePresident as any]
          : [activeExecutive as any, inactiveExecutive as any, vicePresident as any, otherCategoryMember as any];
        return { members, total: members.length };
      }
      return { members: [otherCategoryMember as any], total: 1 };
    };
    storage.getOrganizationMember = async (id) => {
      if (id === activeExecutive.id) return activeExecutive as any;
      if (id === inactiveExecutive.id) return inactiveExecutive as any;
      if (id === vicePresident.id) return vicePresident as any;
      if (id === otherCategoryMember.id) return otherCategoryMember as any;
      return undefined;
    };
    storage.createOrganizationMember = async (member) => ({
      ...member,
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);
    storage.updateOrganizationMember = async (id, updates) => ({
      ...(id === activeExecutive.id
        ? activeExecutive
        : id === vicePresident.id
          ? vicePresident
          : otherCategoryMember),
      ...updates,
      id,
      updatedAt: new Date(),
    } as any);
    storage.reorderOrganizationMembers = async (category, memberIds) => {
      assert.equal(category, "executives");
      assert.deepEqual(memberIds, [inactiveExecutive.id, activeExecutive.id]);
      return [inactiveExecutive, activeExecutive] as any;
    };

    const [{ registerRoutes }] = await Promise.all([import("./routes")]);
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
      const operatorToken = issueAuthToken(operator, process.env.SESSION_SECRET!);
      const noPermissionToken = issueAuthToken(noPermissionOperator!, process.env.SESSION_SECRET!);
      const memberToken = issueAuthToken(regularMember!, process.env.SESSION_SECRET!);
      const request = async (
        path: string,
        options: { token?: string; method?: string; body?: unknown } = {},
      ) => {
        const response = await fetch(`${baseUrl}${path}`, {
          method: options.method,
          headers: {
            ...(options.token ? authHeaders(options.token) : { "Sec-Fetch-Site": "same-origin" }),
            ...(options.body ? { "Content-Type": "application/json" } : {}),
          },
          body: options.body ? JSON.stringify(options.body) : undefined,
        });
        return { status: response.status, body: await response.json() };
      };
      const memberData = {
        name: "New Executive",
        position: "Vice President",
        category: "executives",
        isActive: true,
      };

      const operatorList = await request("/api/organization-members?isActive=false", {
        token: operatorToken,
      });
      assert.equal(operatorList.status, 200);
      assert.deepEqual(
        operatorList.body.members.map((member: any) => member.id),
        [activeExecutive.id, inactiveExecutive.id, vicePresident.id],
      );

      assert.equal(
        (await request("/api/organization-members?isActive=false&category=secretariat", {
          token: operatorToken,
        })).status,
        403,
      );
      assert.equal(
        (await request("/api/organization-members", {
          token: noPermissionToken,
        })).status,
        200,
      );
      assert.equal(
        (await request("/api/organization-members?isActive=false", {
          token: noPermissionToken,
        })).status,
        403,
      );

      assert.equal(
        (await request("/api/organization-members", {
          token: memberToken,
          method: "POST",
          body: memberData,
        })).status,
        403,
      );
      const createdExecutive = await request("/api/organization-members", {
          token: operatorToken,
          method: "POST",
          body: memberData,
        });
      assert.equal(
        createdExecutive.status,
        201,
        JSON.stringify(createdExecutive.body),
      );
      assert.equal(
        (await request("/api/organization-members", {
          token: operatorToken,
          method: "POST",
          body: { ...memberData, category: "secretariat" },
        })).status,
        403,
      );
      assert.equal(
        (await request(`/api/organization-members/${activeExecutive.id}`, {
          token: operatorToken,
          method: "PUT",
          body: { name: "Updated Executive", category: "honorary" },
        })).status,
        200,
      );
      assert.equal(
        (await request(`/api/organization-members/${vicePresident.id}`, {
          token: operatorToken,
          method: "PUT",
          body: { name: "Updated Vice President", category: "vicepresidents" },
        })).status,
        200,
      );
      assert.equal(
        (await request(`/api/organization-members/${activeExecutive.id}`, {
          token: operatorToken,
          method: "PUT",
          body: { category: "secretariat" },
        })).status,
        403,
      );
      assert.equal(
        (await request(`/api/organization-members/${otherCategoryMember.id}`, {
          token: operatorToken,
          method: "PUT",
          body: { name: "Should Be Rejected" },
        })).status,
        403,
      );
      assert.equal(
        (await request(`/api/organization-members/${activeExecutive.id}`, {
          token: operatorToken,
          method: "DELETE",
        })).status,
        403,
      );
      const reordered = await request("/api/organization-members/reorder", {
        token: operatorToken,
        method: "PUT",
        body: {
          category: "executives",
          memberIds: [inactiveExecutive.id, activeExecutive.id],
        },
      });
      assert.equal(reordered.status, 200);
      assert.deepEqual(
        reordered.body.map((member: any) => member.id),
        [inactiveExecutive.id, activeExecutive.id],
      );
      assert.equal(
        (await request("/api/organization-members/reorder", {
          token: operatorToken,
          method: "PUT",
          body: {
            category: "secretariat",
            memberIds: [otherCategoryMember.id],
          },
        })).status,
        403,
      );
      assert.equal(
        (await request("/api/organization-members/reorder", {
          token: memberToken,
          method: "PUT",
          body: {
            category: "executives",
            memberIds: [inactiveExecutive.id, activeExecutive.id],
          },
        })).status,
        403,
      );
    } finally {
      storage.getOrganizationMembers = originalGetOrganizationMembers;
      storage.getOrganizationMember = originalGetOrganizationMember;
      storage.createOrganizationMember = originalCreateOrganizationMember;
      storage.updateOrganizationMember = originalUpdateOrganizationMember;
      storage.reorderOrganizationMembers = originalReorderOrganizationMembers;
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await db.delete(userMemberships).where(eq(userMemberships.id, membership.id));
      await db.delete(users).where(inArray(users.id, [
        operator.id,
        noPermissionOperator!.id,
        regularMember!.id,
      ]));
      await db.delete(rolePermissions).where(eq(rolePermissions.roleId, role.id));
      await db.delete(roles).where(eq(roles.id, role.id));
      await db.delete(tiers).where(eq(tiers.id, tier.id));
      if (originalSessionSecret === undefined) {
        delete process.env.SESSION_SECRET;
      } else {
        process.env.SESSION_SECRET = originalSessionSecret;
      }
    }
  },
);

