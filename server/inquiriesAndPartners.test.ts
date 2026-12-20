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

test("inquiry contracts trim text and reject unsafe or oversized values", () => {
  const parsed = insertInquirySchema.parse({
    category: "membership",
    name: "  Inquiry User  ",
    email: "  inquiry@example.test  ",
    phone: "   ",
    companyName: "  Example Company  ",
    subject: "  Subject  ",
    message: "  A valid inquiry message.  ",
  });

  assert.equal(parsed.name, "Inquiry User");
  assert.equal(parsed.email, "inquiry@example.test");
  assert.equal(parsed.phone, undefined);
  assert.equal(parsed.companyName, "Example Company");
  assert.equal(parsed.subject, "Subject");
  assert.equal(parsed.message, "A valid inquiry message.");

  assert.throws(() => insertInquirySchema.parse({
    category: "membership",
    name: " ",
    email: "inquiry@example.test",
    subject: "Subject",
    message: "Message",
  }));
  assert.throws(() => insertInquirySchema.parse({
    category: "membership",
    name: "Inquiry User",
    email: "inquiry@example.test",
    subject: "x".repeat(201),
    message: "Message",
  }));
  assert.throws(() => insertInquirySchema.parse({
    category: "membership",
    name: "Inquiry User",
    email: "inquiry@example.test",
    subject: "Subject",
    message: "x".repeat(10_001),
  }));
  assert.throws(() => insertInquirySchema.parse({
    category: "unsupported",
    name: "Inquiry User",
    email: "inquiry@example.test",
    subject: "Subject",
    message: "Message",
    password: "must not be accepted",
  }));

  assert.throws(() => insertInquiryReplySchema.parse({
    inquiryId: "not-an-id",
    respondedBy: randomUUID(),
    message: "Reply",
  }));
  assert.throws(() => insertInquiryReplySchema.parse({
    inquiryId: randomUUID(),
    respondedBy: randomUUID(),
    message: " ",
  }));
  assert.throws(() => insertInquiryReplySchema.parse({
    inquiryId: randomUUID(),
    respondedBy: randomUUID(),
    message: "x".repeat(10_001),
  }));
});

test("partner contracts trim text, bound values, and allow only HTTP(S) URLs", () => {
  const parsed = insertPartnerSchema.parse({
    name: "  Partner Name  ",
    nameEn: "  Partner Name EN  ",
    nameZh: "   ",
    logo: "  https://cdn.example.test/logo.svg  ",
    website: "https://partner.example.test",
    description: "  A partner description  ",
    category: "partner",
    order: 4,
    isActive: true,
  });

  assert.equal(parsed.name, "Partner Name");
  assert.equal(parsed.nameEn, "Partner Name EN");
  assert.equal(parsed.nameZh, null);
  assert.equal(parsed.logo, "https://cdn.example.test/logo.svg");
  assert.equal(parsed.description, "A partner description");

  const bareUrlPartner = insertPartnerSchema.parse({
    name: "Bare URL Partner",
    logo: "cdn.example.test/logo.svg",
    website: "partner.example.test",
    category: "partner",
  });
  assert.equal(bareUrlPartner.logo, "https://cdn.example.test/logo.svg");
  assert.equal(bareUrlPartner.website, "https://partner.example.test");
  assert.equal(
    insertPartnerSchema.parse({
      name: "Port Partner",
      logo: "cdn.example.test:8443/logo.svg",
      category: "partner",
    }).logo,
    "https://cdn.example.test:8443/logo.svg",
  );

  const bareUrlMember = memberProfileSchema.parse({
    companyName: "Bare URL Company",
    industry: "Technology",
    country: "Korea",
    city: "Seoul",
    address: "Address",
    website: "company.example.test",
    logo: "cdn.example.test/company.svg",
    contactPerson: "Contact",
    contactEmail: "contact@example.test",
  });
  assert.equal(bareUrlMember.website, "https://company.example.test");
  assert.equal(bareUrlMember.logo, "https://cdn.example.test/company.svg");

  for (const unsafeUrl of ["javascript:alert(1)", "data:text/html,unsafe", "ftp://partner.example.test/logo"]) {
    assert.throws(() => insertPartnerSchema.parse({
      name: "Partner",
      logo: unsafeUrl,
      category: "partner",
    }));
  }
  assert.throws(() => insertPartnerSchema.parse({
    name: " ",
    logo: "https://cdn.example.test/logo.svg",
    category: "partner",
  }));
  assert.throws(() => insertPartnerSchema.parse({
    name: "Partner",
    logo: "https://cdn.example.test/logo.svg",
    category: "partner",
    description: "x".repeat(2_001),
  }));
  assert.throws(() => insertPartnerSchema.parse({
    name: "Partner",
    logo: "https://cdn.example.test/logo.svg",
    category: "partner",
    order: 10_001,
  }));
  assert.throws(() => updatePartnerSchema.parse({}));
  assert.throws(() => updatePartnerSchema.parse({ website: "javascript:alert(1)" }));
});

test(
  "partner routes enforce admin CRUD and keep inactive partners private",
  { skip: !databaseAvailable },
  async () => {
    const originalSessionSecret = process.env.SESSION_SECRET;
    if (!process.env.SESSION_SECRET) {
      process.env.SESSION_SECRET = `partner-route-test-${randomUUID()}`;
    }
    const [{ registerRoutes }, { storage }] = await Promise.all([
      import("./routes"),
      import("./storage"),
    ]);
    const { db } = await import("./db");
    const adminId = randomUUID();
    const memberId = randomUUID();
    const operatorEmail = `partner-operator-${randomUUID()}@example.test`;
    const partnerId = randomUUID();
    const createdId = randomUUID();
    const now = new Date();
    let partner = {
      id: partnerId,
      name: "Existing Partner",
      nameEn: null,
      nameZh: null,
      logo: "https://cdn.example.test/existing.svg",
      website: "https://existing.example.test",
      description: "Existing description",
      descriptionEn: null,
      descriptionZh: null,
      category: "partner",
      isActive: true,
      order: 1,
      createdAt: now,
    };
    const createdPartner = {
      ...partner,
      id: createdId,
      name: "Created Partner",
      logo: "https://cdn.example.test/created.svg",
    };
    const unsafeLegacyPartner = {
      ...partner,
      id: randomUUID(),
      name: "Unsafe Legacy Partner",
      logo: "javascript:alert(1)",
      website: "data:text/html,unsafe",
    };
    let deleted = false;
    const operator = await storage.createUser({
      email: operatorEmail,
      password: "test-password",
      name: "Partner Operator",
      role: "operator",
      userType: "staff",
    });
    const [operatorTier] = await db
      .select()
      .from(tiers)
      .where(eq(tiers.code, "MEMBER"))
      .limit(1);
    const [operatorRole] = await db
      .select()
      .from(roles)
      .where(eq(roles.code, "operator"))
      .limit(1);
    assert.ok(operatorTier, "ACL seed must include the MEMBER tier");
    assert.ok(operatorRole, "ACL seed must include the operator role");
    await db.insert(userMemberships).values({
      userId: operator.id,
      tierId: operatorTier.id,
      roleId: operatorRole.id,
    });
    const originalMethods = {
      getUser: storage.getUser,
      getPartners: storage.getPartners,
      getPartner: storage.getPartner,
      createPartner: storage.createPartner,
      updatePartner: storage.updatePartner,
      deletePartner: storage.deletePartner,
    };
    storage.getUser = async (id) => {
      if (id === adminId) {
        return {
          id: adminId,
          email: "partner-admin@example.test",
          password: "not-returned",
          name: "Partner Admin",
          role: "admin",
          userType: "staff",
          membershipTier: "free",
          isActive: true,
        } as any;
      }
      if (id === memberId) {
        return {
          id: memberId,
          email: "partner-member@example.test",
          password: "not-returned",
          name: "Partner Member",
          role: "user",
          userType: "staff",
          membershipTier: "free",
          isActive: true,
        } as any;
      }
      if (id === operator.id) {
        return {
          ...operator,
          password: "not-returned",
          isActive: true,
        } as any;
      }
      return undefined;
    };
    storage.getPartners = async (filters) => {
      const visiblePartners = deleted
        ? []
        : filters?.active === true
          ? (partner.isActive ? [partner, unsafeLegacyPartner] : [unsafeLegacyPartner])
          : [partner];
      return {
        partners: visiblePartners,
        total: visiblePartners.length,
      };
    };
    storage.getPartner = async (id) => !deleted && id === partner.id ? partner : undefined;
    storage.createPartner = async () => createdPartner;
    storage.updatePartner = async (_id, updates) => {
      partner = { ...partner, ...updates };
      return partner;
    };
    storage.deletePartner = async (id) => {
      if (id === partner.id) {
        deleted = true;
      }
    };

    const app = express();
    app.use(express.json());
    const server = await registerRoutes(app);
    const adminToken = issueAuthToken({ id: adminId, sessionVersion: 0 }, process.env.SESSION_SECRET!);
    const memberToken = issueAuthToken({ id: memberId, sessionVersion: 0 }, process.env.SESSION_SECRET!);
    const operatorToken = issueAuthToken({ id: operator.id, sessionVersion: 0 }, process.env.SESSION_SECRET!);

    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, resolve);
      });
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const baseUrl = `http://127.0.0.1:${address.port}`;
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
        const text = await response.text();
        let body: unknown = text;
        try {
          body = JSON.parse(text);
        } catch {
          // Keep plain text responses available for assertions when needed.
        }
        return { status: response.status, body };
      };
      const validPayload = {
        name: "Created Partner",
        logo: "https://cdn.example.test/created.svg",
        website: "https://created.example.test",
        category: "partner",
        description: "Created description",
        isActive: true,
        order: 2,
      };

      assert.equal((await request("/api/partners")).status, 200);
      const publicPartners = await request("/api/partners");
      assert.equal(publicPartners.status, 200);
      assert.equal((publicPartners.body as any).partners.length, 1);
      assert.equal((publicPartners.body as any).partners[0].id, partner.id);
      assert.equal((await request("/api/partners", { token: memberToken })).body.partners.length, 1);
      assert.equal((await request("/api/partners/not-an-uuid", {
        token: adminToken,
        method: "PUT",
        body: { name: "Invalid ID" },
      })).status, 400);
      assert.equal((await request("/api/partners/not-an-uuid", {
        token: adminToken,
        method: "DELETE",
      })).status, 400);
      assert.equal((await request("/api/partners", {
        token: memberToken,
        method: "POST",
        body: validPayload,
      })).status, 403);
      const operatorList = await request("/api/partners?admin=true", { token: operatorToken });
      assert.equal(operatorList.status, 200);
      assert.equal((operatorList.body as any).partners[0].id, partner.id);
      const operatorCreate = await request("/api/partners", {
        token: operatorToken,
        method: "POST",
        body: validPayload,
      });
      assert.equal(operatorCreate.status, 201);
      const operatorUpdate = await request(`/api/partners/${partnerId}`, {
        token: operatorToken,
        method: "PUT",
        body: { name: "Updated by Operator" },
      });
      assert.equal(operatorUpdate.status, 200);
      assert.equal((operatorUpdate.body as any).name, "Updated by Operator");
      assert.equal((await request("/api/partners", {
        token: adminToken,
        method: "POST",
        body: { ...validPayload, logo: "javascript:alert(1)" },
      })).status, 400);
      assert.equal((await request("/api/partners", {
        token: adminToken,
        method: "POST",
        body: validPayload,
      })).status, 201);

      const update = await request(`/api/partners/${partnerId}`, {
        token: adminToken,
        method: "PUT",
        body: { name: "Updated Partner", isActive: false },
      });
      assert.equal(update.status, 200);
      assert.equal((update.body as any).name, "Updated Partner");
      assert.equal((update.body as any).isActive, false);
      assert.equal((await request(`/api/partners/${partnerId}`, {
        token: adminToken,
        method: "PUT",
        body: { website: "data:text/html,unsafe" },
      })).status, 400);
      assert.deepEqual((await request("/api/partners")).body.partners, []);
      assert.equal(
        (await request("/api/partners?admin=true", { token: adminToken })).body.partners[0].isActive,
        false,
      );

      assert.equal((await request(`/api/partners/${partnerId}`, {
        token: adminToken,
        method: "DELETE",
      })).status, 200);
      assert.equal((await request(`/api/partners/${partnerId}`, {
        token: adminToken,
        method: "DELETE",
      })).status, 404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      storage.getUser = originalMethods.getUser;
      storage.getPartners = originalMethods.getPartners;
      storage.getPartner = originalMethods.getPartner;
      storage.createPartner = originalMethods.createPartner;
      storage.updatePartner = originalMethods.updatePartner;
      storage.deletePartner = originalMethods.deletePartner;
      await db.delete(userMemberships).where(eq(userMemberships.userId, operator.id));
      await db.delete(users).where(eq(users.id, operator.id));
      if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = originalSessionSecret;
    }
  },
);

test("email failures log only delivery metadata", async () => {
  const originalApiKey = process.env.RESEND_API_KEY;
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const originalError = console.error;
  const warningLogs: unknown[][] = [];
  const errorLogs: unknown[][] = [];
  const recipient = "private-recipient@example.test";
  const body = "private inquiry and reply body";

  try {
    delete process.env.RESEND_API_KEY;
    console.warn = (...args: unknown[]) => warningLogs.push(args);
    const missingProviderResult = await new EmailService().sendEmail({
      to: recipient,
      subject: "private subject",
      html: body,
      text: body,
    });
    assert.equal(missingProviderResult, false);
    assert.equal(JSON.stringify(warningLogs).includes(recipient), false);
    assert.equal(JSON.stringify(warningLogs).includes(body), false);

    process.env.RESEND_API_KEY = "test-provider-key";
    globalThis.fetch = async () => new Response("provider response with private data", {
      status: 502,
    });
    console.error = (...args: unknown[]) => errorLogs.push(args);
    const providerFailureResult = await new EmailService().sendEmail({
      to: recipient,
      subject: "private subject",
      html: body,
      text: body,
    });
    assert.equal(providerFailureResult, false);
    const serializedErrors = JSON.stringify(errorLogs);
    assert.equal(serializedErrors.includes(recipient), false);
    assert.equal(serializedErrors.includes(body), false);
    assert.equal(serializedErrors.includes("provider response with private data"), false);
    assert.equal(serializedErrors.includes("test-provider-key"), false);
  } finally {
    if (originalApiKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalApiKey;
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    console.error = originalError;
  }
});

test(
  "inquiry routes reject invalid ids and bound repeated public submissions",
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
    const originalGetUser = storage.getUser;
    const originalCreateInquiry = storage.createInquiry;
    const adminUserId = randomUUID();
    storage.getUser = async (id) => id === adminUserId
      ? ({
          id: adminUserId,
          email: "inquiry-admin@example.test",
          password: "must-not-be-returned",
          name: "Inquiry Admin",
          role: "admin",
          userType: "staff",
          membershipTier: "free",
          isActive: true,
        } as any)
      : undefined;
    storage.createInquiry = async () => ({
      id: randomUUID(),
      category: "membership",
      name: "Inquiry User",
      email: "inquiry@example.test",
      phone: null,
      companyName: null,
      subject: "Subject",
      message: "Message",
      status: "new",
      createdAt: new Date(),
    });

    const app = express();
    // The inquiry limiter is process-wide; a unique client address keeps this
    // test independent from other tests that submit inquiries.
    app.set("trust proxy", 1);
    const clientAddress = `203.0.113.${(randomUUID().charCodeAt(0) % 200) + 1}`;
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
      const invalidIdResponse = await fetch(`${baseUrl}/api/inquiries/not-an-uuid`, {
        headers: {
          ...authHeaders(issueAuthToken(
            { id: adminUserId, sessionVersion: 0 },
            process.env.SESSION_SECRET!,
          )),
        },
      });
      assert.equal(invalidIdResponse.status, 400);

      const currentPrivacyPolicyResponse = await fetch(`${baseUrl}/api/policies/privacy`);
      assert.equal(currentPrivacyPolicyResponse.status, 200);
      const currentPrivacyPolicy = await currentPrivacyPolicyResponse.json() as { version: string };
      const requestBody = {
        category: "membership",
        name: "Inquiry User",
        email: "inquiry@example.test",
        subject: "Subject",
        message: "Message",
        privacyConsent: {
          agreed: true,
          policyVersion: currentPrivacyPolicy.version,
          purpose: "inquiry_privacy",
        },
      };
      const missingConsentResponse = await fetch(`${baseUrl}/api/inquiries`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", "X-Forwarded-For": clientAddress },
        body: JSON.stringify({
          category: "membership",
          name: "Missing Consent",
          email: "missing-consent@example.test",
          subject: "Subject",
          message: "Message",
        }),
      });
      assert.equal(missingConsentResponse.status, 400);

      const falseConsentResponse = await fetch(`${baseUrl}/api/inquiries`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", "X-Forwarded-For": clientAddress },
        body: JSON.stringify({
          ...requestBody,
          email: "false-consent@example.test",
          privacyConsent: {
            agreed: false,
            policyVersion: currentPrivacyPolicy.version,
            purpose: "inquiry_privacy",
          },
        }),
      });
      assert.equal(falseConsentResponse.status, 400);

      const oldConsentResponse = await fetch(`${baseUrl}/api/inquiries`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", "X-Forwarded-For": clientAddress },
        body: JSON.stringify({
          ...requestBody,
          email: "old-consent@example.test",
          privacyConsent: {
            agreed: true,
            policyVersion: `stale-${randomUUID()}`,
            purpose: "inquiry_privacy",
          },
        }),
      });
      assert.equal(oldConsentResponse.status, 409);

      const responses = [];
      for (let index = 0; index < 6; index += 1) {
        responses.push(await fetch(`${baseUrl}/api/inquiries`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", "X-Forwarded-For": clientAddress },
          body: JSON.stringify(requestBody),
        }));
      }
      assert.deepEqual(responses.slice(0, 5).map((response) => response.status), [201, 201, 429, 429, 429]);
      assert.equal(responses[5].status, 429);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      storage.getUser = originalGetUser;
      storage.createInquiry = originalCreateInquiry;
      if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = originalSessionSecret;
    }
  },
);

test(
  "inquiry responder DTOs exclude password and unrelated account fields",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const suffix = randomUUID();

    const admin = await storage.createUser({
      email: `member-admin-${suffix}@example.test`,
      password: "test-password",
      name: "Member Admin",
      role: "admin",
      userType: "staff",
    });
    const responder = await storage.createUser({
      email: `inquiry-responder-${suffix}@example.test`,
      password: "test-password",
      name: "Inquiry Responder",
      role: "operator",
      userType: "staff",
    });
    const inquiryInput = {
      category: "membership" as const,
      name: "Inquiry Contact",
      email: `inquiry-contact-${suffix}@example.test`,
      phone: null,
      companyName: null,
      subject: "DTO test",
      message: "DTO response test",
    };
    const inquiry = await storage.createInquiry(inquiryInput);

    try {
      await storage.createInquiryReply({
        inquiryId: inquiry.id,
        respondedBy: responder.id,
        message: "Safe responder test",
      });
      const result = await storage.getInquiryWithReplies(inquiry.id);
      assert.ok(result);
      assert.deepEqual(result.replies[0].responder, {
        id: responder.id,
        name: responder.name,
      });
      assert.equal("password" in result.replies[0].responder!, false);
      assert.equal("email" in result.replies[0].responder!, false);
      await assert.rejects(
        () => storage.deleteUserAccount(responder.id),
        (error: unknown) =>
          error instanceof UserDeletionError
          && error.code === "HAS_INQUIRY_HISTORY",
      );

      await assert.rejects(
        () => storage.createInquiry(inquiryInput),
        (error: unknown) => error instanceof DuplicateInquiryError,
      );
    } finally {
      await db.delete(inquiries).where(eq(inquiries.id, inquiry.id));
      await db.delete(users).where(inArray(users.id, [admin.id, responder.id]));
    }
  },
);

