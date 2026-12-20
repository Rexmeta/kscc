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
  "effective ACL changes are reflected without a process restart",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const [{ getUserPermissions }] = await Promise.all([
      import("./permissions"),
    ]);
    const suffix = randomUUID();

    const admin = await storage.createUser({
      email: `member-admin-${suffix}@example.test`,
      password: "test-password",
      name: "Member Admin",
      role: "admin",
      userType: "staff",
    });
    const user = await storage.createUserForRegistration({
      email: `authorization-sync-${suffix}@example.test`,
      password: "test-password",
      name: "Authorization Sync Test",
      userType: "staff",
    });
    const [tier] = await db.insert(tiers).values({
      code: `test-tier-${suffix}`,
      name: "Operator ACL Test Tier",
    }).returning();
    const [role] = await db.insert(roles).values({
      code: `test-role-${suffix}`,
      name: "Operator ACL Test Role",
    }).returning();
    const [permission] = await db.insert(permissions).values({
      key: `inquiry.read.${suffix}`,
      resource: "inquiry",
      action: "read",
      description: "Operator ACL regression permission",
    }).returning();
    await db.insert(rolePermissions).values({
      roleId: role.id,
      permissionId: permission.id,
    });
    const [membership] = await db.insert(userMemberships).values({
      userId: user.id,
      tierId: tier.id,
      roleId: role.id,
      expiresAt: new Date(Date.now() + 60_000),
    }).returning();

    try {
      assert.equal((await getUserPermissions(user.id)).has(permission.key), true);

      await db.update(userMemberships)
        .set({ isActive: false })
        .where(eq(userMemberships.id, membership.id));
      assert.equal((await getUserPermissions(user.id)).has(permission.key), false);

      await db.update(userMemberships)
        .set({ isActive: true })
        .where(eq(userMemberships.id, membership.id));
      await db.update(userMemberships)
        .set({ startedAt: new Date(Date.now() + 60_000) })
        .where(eq(userMemberships.id, membership.id));
      assert.equal((await getUserPermissions(user.id)).has(permission.key), false);

      await db.update(userMemberships)
        .set({ startedAt: new Date(Date.now() - 60_000) })
        .where(eq(userMemberships.id, membership.id));
      await db.update(users)
        .set({ isActive: false })
        .where(eq(users.id, user.id));
      assert.equal((await getUserPermissions(user.id)).has(permission.key), false);
    } finally {
      await db.delete(userMemberships).where(eq(userMemberships.id, membership.id));
      await db.delete(rolePermissions).where(eq(rolePermissions.roleId, role.id));
      await db.delete(permissions).where(eq(permissions.id, permission.id));
      await db.delete(users).where(inArray(users.id, [admin.id, user.id]));
      await db.delete(roles).where(eq(roles.id, role.id));
      await db.delete(tiers).where(eq(tiers.id, tier.id));
    }
  },
);

test(
  "event registration enforces publication, timing, closure, capacity, and server-owned state",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const eventIds: string[] = [];
    const userIds: string[] = [];
    const now = Date.now();

    const createEvent = async (options: {
      status?: "draft" | "published" | "archived";
      publishedAt?: Date | null;
      expiresAt?: Date | null;
      eventDate?: Date;
      registrationDeadline?: Date;
      capacity?: number;
      closed?: boolean;
    } = {}) => {
      const [event] = await db
        .insert(posts)
        .values({
          postType: "event",
          status: options.status || "published",
          visibility: "public",
          slug: `registration-rules-${randomUUID()}`,
          primaryLocale: "ko",
          publishedAt: options.publishedAt === undefined
            ? new Date(now - 60_000)
            : options.publishedAt,
          expiresAt: options.expiresAt,
        })
        .returning();
      eventIds.push(event.id);

      const meta = [
        {
          postId: event.id,
          key: "event.eventDate",
          valueTimestamp: options.eventDate || new Date(now + 3_600_000),
        },
        ...(options.registrationDeadline
          ? [{
              postId: event.id,
              key: "event.registrationDeadline",
              valueTimestamp: options.registrationDeadline,
            }]
          : []),
        ...(options.capacity !== undefined
          ? [{
              postId: event.id,
              key: "event.capacity",
              valueNumber: options.capacity,
            }]
          : []),
        ...(options.closed
          ? [{
              postId: event.id,
              key: "event.registrationClosed",
              valueBoolean: true,
            }]
          : []),
      ];
      await db.insert(postMeta).values(meta as any);
      return event;
    };

    const createUser = async () => {
      const [user] = await db
        .insert(users)
        .values({
          email: `event-rules-${randomUUID()}@example.test`,
          password: "test-password",
          name: "Event Rules Test User",
        })
        .returning();
      userIds.push(user.id);
      return user;
    };

    const assertRejected = async (
      eventOptions: Parameters<typeof createEvent>[0],
      code: EventRegistrationError["code"],
    ) => {
      const event = await createEvent(eventOptions);
      const user = await createUser();
      await assert.rejects(
        () => storage.registerForEvent({
          eventId: event.id,
          userId: user.id,
          attendeeName: user.name,
          attendeeEmail: user.email,
        }),
        (error: unknown) =>
          error instanceof EventRegistrationError && error.code === code,
      );
    };

    try {
      await assertRejected({ status: "draft" }, "EVENT_NOT_PUBLISHED");
      await assertRejected(
        { publishedAt: new Date(now + 60_000) },
        "EVENT_NOT_PUBLISHED",
      );
      await assertRejected(
        { expiresAt: new Date(now - 60_000) },
        "EVENT_EXPIRED",
      );
      await assertRejected(
        { eventDate: new Date(now - 60_000) },
        "EVENT_NOT_STARTED",
      );
      await assertRejected(
        { registrationDeadline: new Date(now - 60_000) },
        "EVENT_CLOSED",
      );
      await assertRejected({ closed: true }, "EVENT_CLOSED");

      const event = await createEvent({ capacity: 1 });
      const firstUser = await createUser();
      const secondUser = await createUser();
      const firstRegistration = await storage.registerForEvent({
        eventId: event.id,
        userId: firstUser.id,
        attendeeName: "Submitted name",
        attendeeEmail: "submitted@example.test",
        status: "attended",
        paymentStatus: "paid",
      });
      assert.equal(firstRegistration.status, "registered");
      assert.equal(firstRegistration.paymentStatus, "free");

      await assert.rejects(
        () => storage.registerForEvent({
          eventId: event.id,
          userId: secondUser.id,
          attendeeName: secondUser.name,
          attendeeEmail: secondUser.email,
        }),
        (error: unknown) =>
          error instanceof EventRegistrationError &&
          error.code === "EVENT_CAPACITY_REACHED",
      );
      await assert.rejects(
        () => storage.registerForEvent({
          eventId: event.id,
          userId: firstUser.id,
          attendeeName: firstUser.name,
          attendeeEmail: firstUser.email,
        }),
        (error: unknown) =>
          error instanceof EventRegistrationError &&
          error.code === "REGISTRATION_DUPLICATE",
      );

      const concurrentEvent = await createEvent({ capacity: 1 });
      const concurrentUsers = await Promise.all([createUser(), createUser()]);
      const concurrentResults = await Promise.allSettled(
        concurrentUsers.map((user) => storage.registerForEvent({
          eventId: concurrentEvent.id,
          userId: user.id,
          attendeeName: user.name,
          attendeeEmail: user.email,
        })),
      );
      assert.equal(
        concurrentResults.filter((result) => result.status === "fulfilled").length,
        1,
      );
      assert.equal(
        concurrentResults.filter(
          (result) =>
            result.status === "rejected" &&
            result.reason instanceof EventRegistrationError &&
            result.reason.code === "EVENT_CAPACITY_REACHED",
        ).length,
        1,
      );

      const cancelled = await storage.cancelEventRegistration(
        firstRegistration.id,
        firstUser.id,
      );
      assert.equal(cancelled.status, "cancelled");

      const secondRegistration = await storage.registerForEvent({
        eventId: event.id,
        userId: secondUser.id,
        attendeeName: secondUser.name,
        attendeeEmail: secondUser.email,
      });
      assert.equal(secondRegistration.status, "registered");

      await assert.rejects(
        () => storage.registerForEvent({
          eventId: event.id,
          userId: firstUser.id,
          attendeeName: firstUser.name,
          attendeeEmail: firstUser.email,
        }),
        (error: unknown) =>
          error instanceof EventRegistrationError &&
          error.code === "EVENT_CAPACITY_REACHED",
      );
    } finally {
      if (eventIds.length > 0) {
        await db.delete(eventRegistrations).where(inArray(eventRegistrations.eventId, eventIds));
        await db.delete(postMeta).where(inArray(postMeta.postId, eventIds));
        await db.delete(posts).where(inArray(posts.id, eventIds));
      }
      if (userIds.length > 0) {
        await db.delete(users).where(inArray(users.id, userIds));
      }
    }
  },
);

test(
  "registration and authorization mutations keep account and ACL state aligned",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const [{ getUserPermissions }] = await Promise.all([
      import("./permissions"),
    ]);
    const suffix = randomUUID();

    const admin = await storage.createUser({
      email: `member-admin-${suffix}@example.test`,
      password: "test-password",
      name: "Member Admin",
      role: "admin",
      userType: "staff",
    });
    const [memberRole] = await db
      .select()
      .from(roles)
      .where(eq(roles.code, "member"))
      .limit(1);
    const [operatorRole] = await db
      .select()
      .from(roles)
      .where(eq(roles.code, "operator"))
      .limit(1);
    const [adminRole] = await db
      .select()
      .from(roles)
      .where(eq(roles.code, "admin"))
      .limit(1);
    const [memberTier] = await db
      .select()
      .from(tiers)
      .where(eq(tiers.code, "MEMBER"))
      .limit(1);

    assert.ok(memberRole, "ACL seed must include the member role");
    assert.ok(operatorRole, "ACL seed must include the operator role");
    assert.ok(adminRole, "ACL seed must include the admin role");
    assert.ok(memberTier, "ACL seed must include the MEMBER tier");

    const user = await storage.createUserForRegistration({
      email: `authorization-sync-${suffix}@example.test`,
      password: "test-password",
      name: "Authorization Sync Test",
      userType: "staff",
    });

    try {
      const initialPermissions = await getUserPermissions(user.id);
      assert.equal(user.role, "user");
      assert.equal(initialPermissions.has("system.dashboard"), false);

      const updatedByMembership = await storage.updateUserMembership(
        user.id,
        memberTier.id,
        operatorRole.id,
      );
      assert.equal(updatedByMembership?.role, "operator");
      assert.equal((await getUserPermissions(user.id)).has("system.dashboard"), true);

      await assert.rejects(
        () => storage.updateUserMembership(user.id, randomUUID(), randomUUID()),
        AuthorizationStateError,
      );
      const unchangedMemberships = await db
        .select({ roleId: userMemberships.roleId })
        .from(userMemberships)
        .where(and(
          eq(userMemberships.userId, user.id),
          eq(userMemberships.isActive, true),
        ));
      assert.deepEqual(unchangedMemberships, [{ roleId: operatorRole.id }]);

      const demoted = await storage.updateUserAuthorization(user.id, {}, "user");
      assert.equal(demoted?.role, "user");
      assert.equal((await getUserPermissions(user.id)).has("system.dashboard"), false);
      assert.equal((await getUserPermissions(user.id)).has("member.read"), true);

      await storage.updateUserAuthorization(user.id, { isActive: false });
      assert.equal((await getUserPermissions(user.id)).size, 0);
      const inactiveMemberships = await db
        .select()
        .from(userMemberships)
        .where(and(
          eq(userMemberships.userId, user.id),
          eq(userMemberships.isActive, true),
        ));
      assert.equal(inactiveMemberships.length, 0);

      await storage.updateUserAuthorization(user.id, { isActive: true });
      const reactivated = await storage.getUser(user.id);
      assert.equal(reactivated?.role, "user");
      assert.equal((await getUserPermissions(user.id)).has("member.read"), true);

      const bootstrapped = await storage.bootstrapAdmin(user.email);
      assert.equal(bootstrapped.role, "admin");
      assert.equal((await getUserPermissions(user.id)).has("system.dashboard"), true);
      await storage.bootstrapAdmin(user.email);
      const activeAdminMemberships = await db
        .select()
        .from(userMemberships)
        .where(and(
          eq(userMemberships.userId, user.id),
          eq(userMemberships.isActive, true),
        ));
      assert.equal(activeAdminMemberships.length, 1);
      const finalUser = await storage.getUser(user.id);
      assert.equal(finalUser?.role, "admin");
    } finally {
      await db.delete(users).where(inArray(users.id, [admin.id, user.id]));
    }
  },
);

test(
  "compact post lists select the requested locale and fall back to the primary locale",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const requestedLocalePost = await createPost(db, { slugPrefix: "requested-locale" });
    const fallbackPost = await createPost(db, { slugPrefix: "primary-locale-fallback" });

    try {
      await db.insert(postTranslations).values([
        {
          postId: requestedLocalePost.id,
          locale: "ko",
          title: "한국어 제목",
          excerpt: "한국어 요약",
          content: "한국어 전체 본문",
        },
        {
          postId: requestedLocalePost.id,
          locale: "en",
          title: "English title",
          excerpt: "English summary",
          content: "English full article body",
        },
        {
          postId: fallbackPost.id,
          locale: "ko",
          title: "기본 제목",
          excerpt: "기본 요약",
          content: "기본 전체 본문",
        },
      ]);

      const result = await storage.getPosts({
        postType: "news",
        status: "published",
        locale: "en",
        compact: true,
        limit: 100,
      });
      const requestedLocale = result.posts.find((post) => post.id === requestedLocalePost.id);
      const fallback = result.posts.find((post) => post.id === fallbackPost.id);

      assert.ok(requestedLocale);
      assert.deepEqual(
        requestedLocale.translations.map((translation) => ({
          locale: translation.locale,
          title: translation.title,
        })),
        [{ locale: "en", title: "English title" }],
      );
      assert.equal(requestedLocale.translations[0].content, null);

      assert.ok(fallback);
      assert.deepEqual(
        fallback.translations.map((translation) => ({
          locale: translation.locale,
          title: translation.title,
        })),
        [{ locale: "ko", title: "기본 제목" }],
      );
      assert.equal(fallback.translations[0].content, null);
    } finally {
      await db.delete(postTranslations).where(eq(postTranslations.postId, requestedLocalePost.id));
      await db.delete(postTranslations).where(eq(postTranslations.postId, fallbackPost.id));
      await db.delete(posts).where(eq(posts.id, requestedLocalePost.id));
      await db.delete(posts).where(eq(posts.id, fallbackPost.id));
    }
  },
);

test(
  "concurrent event registrations leave only one row for an event and user",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const [event] = await db
      .insert(posts)
      .values({
        postType: "event",
        status: "published",
        visibility: "public",
        slug: `concurrent-registration-${randomUUID()}`,
        primaryLocale: "ko",
      })
      .returning();
    const [user] = await db
      .insert(users)
      .values({
        email: `registration-${randomUUID()}@example.test`,
        password: "test-password",
        name: "Registration Test User",
      })
      .returning();

    try {
      const attempts = await Promise.all(
        Array.from({ length: 16 }, () =>
          storage.createEventRegistration({
            eventId: event.id,
            userId: user.id,
            attendeeName: user.name,
            attendeeEmail: user.email,
          }),
        ),
      );
      const successfulInserts = attempts.filter(Boolean);
      const rows = await db
        .select()
        .from(eventRegistrations)
        .where(
          and(
            eq(eventRegistrations.eventId, event.id),
            eq(eventRegistrations.userId, user.id),
          ),
        );

      assert.equal(successfulInserts.length, 1);
      assert.equal(rows.length, 1);
    } finally {
      await db
        .delete(eventRegistrations)
        .where(
          and(
            eq(eventRegistrations.eventId, event.id),
            eq(eventRegistrations.userId, user.id),
          ),
        );
      await db.delete(posts).where(eq(posts.id, event.id));
      await db.delete(users).where(eq(users.id, user.id));
    }
  },
);

test(
  "collection page sizes stay bounded for invalid and oversized limits",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const seededPosts = await db
      .insert(posts)
      .values(
        Array.from({ length: 101 }, (_, index) => ({
          postType: "news" as const,
          status: "published" as const,
          visibility: "public" as const,
          slug: `pagination-${index}-${randomUUID()}`,
          primaryLocale: "ko" as const,
          publishedAt: new Date(),
        })),
      )
      .returning();
    const seededMembers = await db
      .insert(members)
      .values(
        Array.from({ length: 51 }, (_, index) => ({
          companyName: `Pagination Test Company ${index}`,
          industry: "Testing",
          country: "Korea",
          city: "Seoul",
          address: "Test address",
          contactPerson: "Test contact",
          contactEmail: `pagination-${randomUUID()}-${index}@example.test`,
          isPublic: true,
          membershipStatus: "active",
        })),
      )
      .returning({ id: members.id });
    const seededUsers = await db
      .insert(users)
      .values(
        Array.from({ length: 51 }, (_, index) => ({
          email: `collection-pagination-${randomUUID()}-${index}@example.test`,
          password: "test-password",
          name: `Pagination User ${index}`,
        })),
      )
      .returning({ id: users.id });
    const seededPartners = await db
      .insert(partners)
      .values(
        Array.from({ length: 51 }, (_, index) => ({
          name: `Pagination Partner ${index}`,
          logo: `https://example.test/logo-${index}.png`,
          category: "partner",
          isActive: true,
          order: index,
        })),
      )
      .returning({ id: partners.id });
    const seededOrganizationMembers = await db
      .insert(organizationMembers)
      .values(
        Array.from({ length: 51 }, (_, index) => ({
          name: `Pagination Organization Member ${index}`,
          position: "Member",
          category: "secretariat",
          isActive: true,
          sortOrder: index,
        })),
      )
      .returning({ id: organizationMembers.id });

    try {
      const memberResults = await Promise.all([
        storage.getMembers({ limit: 10_000 }),
        storage.getMembers({ limit: -10 }),
        storage.getMembers({ limit: Number.NaN }),
      ]);
      const postResults = await Promise.all([
        storage.getPosts({ limit: 10_000 }),
        storage.getPosts({ limit: -10 }),
        storage.getPosts({ limit: Number.NaN }),
      ]);

      assert.equal(memberResults[0].members.length, 50);
      assert.equal(memberResults[1].members.length, 1);
      assert.equal(memberResults[2].members.length, 50);
      const userResults = await Promise.all([
        storage.getUsers({ limit: 10_000 }),
        storage.getUsers({ limit: -10 }),
        storage.getUsers({ limit: Number.NaN }),
      ]);
      const partnerResults = await Promise.all([
        storage.getPartners({ limit: 10_000 }),
        storage.getPartners({ limit: -10 }),
        storage.getPartners({ limit: Number.NaN }),
      ]);
      const organizationResults = await Promise.all([
        storage.getOrganizationMembers({ limit: 10_000 }),
        storage.getOrganizationMembers({ limit: -10 }),
        storage.getOrganizationMembers({ limit: Number.NaN }),
      ]);
      assert.equal(userResults[0].users.length, 50);
      assert.equal(userResults[1].users.length, 1);
      assert.equal(userResults[2].users.length, 50);
      assert.equal(partnerResults[0].partners.length, 50);
      assert.equal(partnerResults[1].partners.length, 1);
      assert.equal(partnerResults[2].partners.length, 50);
      assert.equal(organizationResults[0].members.length, 50);
      assert.equal(organizationResults[1].members.length, 1);
      assert.equal(organizationResults[2].members.length, 50);
      assert.equal(postResults[0].posts.length, 100);
      assert.equal(postResults[1].posts.length, 1);
      assert.equal(postResults[2].posts.length, 50);
    } finally {
      await db.delete(organizationMembers).where(
        inArray(organizationMembers.id, seededOrganizationMembers.map(({ id }) => id)),
      );
      await db.delete(partners).where(
        inArray(partners.id, seededPartners.map(({ id }) => id)),
      );
      await db.delete(users).where(inArray(users.id, seededUsers.map(({ id }) => id)));
      await db.delete(members).where(inArray(members.id, seededMembers.map(({ id }) => id)));
      await db.delete(posts).where(inArray(posts.id, seededPosts.map(({ id }) => id)));
    }
  },
);

