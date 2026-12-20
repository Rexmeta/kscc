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

test("organization member ordering is deterministic for public and admin views", () => {
  const members = [
    { id: "b", name: "김민수", sortOrder: 10, isActive: true },
    { id: "a", name: "김민수", sortOrder: 10, isActive: false },
    { id: "c", name: "이서준", sortOrder: 10, isActive: true },
    { id: "d", name: "박지훈", sortOrder: 20, isActive: true },
  ];

  assert.deepEqual(
    sortOrganizationMembers(members).map((member) => member.id),
    ["a", "b", "c", "d"],
  );
  assert.deepEqual(
    sortOrganizationMembers(members.filter((member) => member.isActive)).map((member) => member.id),
    ["b", "c", "d"],
  );
});

test("organization categories keep the public and admin contract in order", () => {
  assert.deepEqual(ORGANIZATION_CATEGORY_ORDER, [
    "executives",
    "honorary",
    "vicepresidents",
    "secretary_office",
    "directors",
    "advisors",
    "secretariat",
    "committees",
    "organizations",
  ]);
  assert.deepEqual(ORGANIZATION_CATEGORY_LABELS.secretary_office, {
    ko: "비서실",
    en: "Secretary Office",
    zh: "秘书室",
  });
  assert.equal(isExecutiveManagementCategory("secretary_office"), false);
});

test("member service flags honor explicit disablement and released defaults", () => {
  const disabled = getMemberServiceFlags({
    NODE_ENV: "development",
    MEMBER_SERVICE_ENABLED: "false",
    MEMBER_SERVICE_DIRECTORY_ENABLED: "true",
    MEMBER_SERVICE_RECOMMENDATION_ENABLED: "true",
  });
  assert.deepEqual(disabled, {
    enabled: false,
    directory: false,
    recommendation: false,
    connections: false,
    opportunities: false,
    operator: false,
  });

  const developmentDefaults = getMemberServiceFlags({ NODE_ENV: "development" });
  assert.equal(developmentDefaults.enabled, true);
  assert.equal(developmentDefaults.directory, true);

  const productionDefaults = getMemberServiceFlags({ NODE_ENV: "production" });
  assert.deepEqual(productionDefaults, {
    enabled: true,
    directory: true,
    recommendation: false,
    connections: false,
    opportunities: false,
    operator: false,
  });
});

// The API authenticates with an HttpOnly session cookie plus a double-submit
// CSRF token; tests must exercise that same contract.
function authHeaders(token: string): Record<string, string> {
  const csrfToken = "regression-csrf-token";
  return {
    Cookie: `${AUTH_SESSION_COOKIE}=${token}; ${CSRF_COOKIE}=${csrfToken}`,
    "x-csrf-token": csrfToken,
    "Sec-Fetch-Site": "same-origin",
  };
}

const databaseAvailable = Boolean(process.env.DATABASE_URL);

test("password hashing uses the target cost and identifies legacy hashes", async () => {
  const currentHash = await hashPassword("password-policy-test");
  assert.equal(bcrypt.getRounds(currentHash), BCRYPT_WORK_FACTOR);
  assert.equal(needsPasswordRehash(currentHash), false);

  const legacyHash = await bcrypt.hash("password-policy-test", BCRYPT_WORK_FACTOR - 2);
  assert.equal(bcrypt.getRounds(legacyHash), BCRYPT_WORK_FACTOR - 2);
  assert.equal(needsPasswordRehash(legacyHash), true);
});

test("account tokens require the pinned algorithm and required claims", () => {
  const secret = `auth-token-test-${randomUUID()}`;
  const validToken = issueAuthToken(
    { id: randomUUID(), sessionVersion: 3 },
    secret,
  );
  const validPayload = verifyAuthToken(validToken, secret);
  assert.equal(validPayload.sv, 3);

  const alternateAlgorithm = jwt.sign(
    { id: validPayload.id, sv: 3 },
    secret,
    { algorithm: "HS384", expiresIn: "1h" },
  );
  assert.throws(() => verifyAuthToken(alternateAlgorithm, secret));

  const missingIdentity = jwt.sign(
    { sv: 3 },
    secret,
    { algorithm: "HS256", expiresIn: "1h" },
  );
  assert.throws(() => verifyAuthToken(missingIdentity, secret));

  const missingExpiry = jwt.sign(
    { id: validPayload.id, sv: 3 },
    secret,
    { algorithm: "HS256", noTimestamp: true },
  );
  assert.throws(() => verifyAuthToken(missingExpiry, secret));

  const tampered = `${validToken.slice(0, -1)}${validToken.endsWith("a") ? "b" : "a"}`;
  assert.throws(() => verifyAuthToken(tampered, secret));
});

test(
  "authentication lifecycle normalizes identities and revokes old credentials",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const originalSessionSecret = process.env.SESSION_SECRET;
    if (!process.env.SESSION_SECRET) {
      process.env.SESSION_SECRET = `auth-lifecycle-test-${randomUUID()}`;
    }
    const suffix = randomUUID();
    const admin = await storage.createUser({
      email: `auth-admin-${suffix}@example.test`,
      password: "admin-password",
      name: "Auth Admin",
      role: "admin",
      userType: "staff",
    });
    const user = await storage.createUser({
      email: `auth-user-${suffix}@example.test`,
      password: "initial-password",
      name: "Auth User",
      userType: "staff",
    });
    const user2 = await storage.createUser({
      email: `auth-user-two-${suffix}@example.test`,
      password: "initial-password",
      name: "Auth User Two",
      userType: "staff",
    });
    let consentedRegistrationUserId: string | undefined;
    let companyRegistrationUserId: string | undefined;
    let privacyPolicyTestUserId: string | undefined;
    let privacyPolicyTestInquiryId: string | undefined;
    let privacyPolicyTestVersion: string | undefined;
    let privacyPolicyPostId: string | undefined;
    let privacyPolicyTranslationId: string | undefined;
    let originalPrivacyHistoryIds: string[] = [];
    let originalPrivacyPolicy: {
      version: string;
      effectiveDate: string;
      title: string;
      content: string;
    } | undefined;
    await db
      .update(users)
      .set({ password: await bcrypt.hash("initial-password", BCRYPT_WORK_FACTOR - 2) })
      .where(eq(users.id, user.id));

    const [{ registerRoutes }] = await Promise.all([import("./routes")]);
    const app = express();
    app.use(express.json());
    const server = await registerRoutes(app);
    let temporaryPolicyVersion: number | undefined;

    try {
      const [latestPolicyVersion] = await db
        .select()
        .from(memberCodeOfConductVersions)
        .orderBy(desc(memberCodeOfConductVersions.version))
        .limit(1);
      assert.ok(latestPolicyVersion);
      temporaryPolicyVersion = latestPolicyVersion.version + 1;
      await db.insert(memberCodeOfConductVersions).values({
        version: temporaryPolicyVersion,
        title: latestPolicyVersion.title,
        content: latestPolicyVersion.content,
        publishedBy: admin.id,
        publishedAt: new Date(),
      });

      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, resolve);
      });
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const baseUrl = `http://127.0.0.1:${address.port}`;
      const testCsrfToken = "regression-test-csrf-token";
      const request = async (
        path: string,
        options: { token?: string; method?: string; body?: unknown } = {},
      ) => {
        const response = await fetch(`${baseUrl}${path}`, {
          method: options.method,
          headers: {
            Origin: baseUrl,
            "Sec-Fetch-Site": "same-origin",
            ...(options.token ? {
              Cookie: `auth_session=${options.token}; csrf_token=${testCsrfToken}`,
              "x-csrf-token": testCsrfToken,
            } : {}),
            ...(options.token ? authHeaders(options.token) : { "Sec-Fetch-Site": "same-origin" }),
            ...(options.body ? { "Content-Type": "application/json" } : {}),
          },
          body: options.body ? JSON.stringify(options.body) : undefined,
        });
        const responseText = await response.text();
        let body: unknown = responseText;
        try {
          body = JSON.parse(responseText);
        } catch {
          // Empty responses, such as logout, are expected.
        }
        const authCookie = response.headers
          .getSetCookie()
          .find((cookie) => cookie.startsWith("auth_session="));
        const authToken = authCookie?.split(";")[0]?.slice("auth_session=".length);
        if (authToken && body && typeof body === "object" && !Array.isArray(body)) {
          body = { ...body, token: authToken };
        }
        return { status: response.status, body };
      };

      const publishedPolicyResponse = await request("/api/policies/member-code-of-conduct");
      assert.equal(publishedPolicyResponse.status, 200);
      const publishedPolicy = publishedPolicyResponse.body as {
        version: number;
        title: string;
        content: string;
      };
      assert.equal(publishedPolicy.title, "KSCC 회원 행동강령 및 윤리규정");
      assert.ok(publishedPolicy.version > 0);
      assert.ok(publishedPolicy.content.length > 0);

      const privacyPolicyResponse = await request("/api/policies/privacy");
      assert.equal(privacyPolicyResponse.status, 200);
      originalPrivacyPolicy = privacyPolicyResponse.body as typeof originalPrivacyPolicy;
      assert.ok(originalPrivacyPolicy);
      assert.ok(originalPrivacyPolicy.version);
      assert.ok(originalPrivacyPolicy.effectiveDate);
      const suppliedPrivacyPolicy = readFileSync(
        join(process.cwd(), "attached_assets", "Pasted-KSCC-KR-Replit-KSCC-KR-KSCC-https--1790940448154_1790940448161.txt"),
        "utf8",
      );
      assert.equal(originalPrivacyPolicy.content, suppliedPrivacyPolicy);
      assert.equal(originalPrivacyPolicy.version, INITIAL_PRIVACY_POLICY_VERSION);
      const legacyPrivacyPolicyResponse = await request(
        `/api/admin/policies/privacy/versions/${encodeURIComponent(LEGACY_PRIVACY_POLICY_VERSION)}`,
        { token: issueAuthToken(admin, process.env.SESSION_SECRET!) },
      );
      assert.equal(legacyPrivacyPolicyResponse.status, 200);
      assert.equal(
        (legacyPrivacyPolicyResponse.body as { content: string }).content,
        LEGACY_PRIVACY_POLICY_CONTENT,
      );
      const [privacyPage] = await db.select().from(posts).where(eq(posts.slug, PRIVACY_POLICY_SLUG)).limit(1);
      assert.ok(privacyPage);
      privacyPolicyPostId = privacyPage.id;
      const [privacyTranslation] = await db
        .select()
        .from(postTranslations)
        .where(and(
          eq(postTranslations.postId, privacyPage.id),
          eq(postTranslations.locale, "ko"),
        ))
        .limit(1);
      assert.ok(privacyTranslation);
      privacyPolicyTranslationId = privacyTranslation.id;
      originalPrivacyHistoryIds = (await db
        .select({ id: postTranslationHistory.id })
        .from(postTranslationHistory)
        .where(eq(postTranslationHistory.postId, privacyPage.id)))
        .map(({ id }) => id);

      const userTokenForPolicyDeniedCheck = issueAuthToken(user, process.env.SESSION_SECRET!);
      const deniedPrivacyPublish = await request("/api/admin/policies/privacy/publish", {
        token: userTokenForPolicyDeniedCheck,
        method: "POST",
        body: {
          version: `denied-${suffix}`,
          effectiveDate: originalPrivacyPolicy.effectiveDate,
          content: originalPrivacyPolicy.content,
        },
      });
      assert.equal(deniedPrivacyPublish.status, 403);

      const [initialPolicyVersion] = await db
        .select()
        .from(memberCodeOfConductVersions)
        .where(eq(memberCodeOfConductVersions.version, 1))
        .limit(1);
      assert.ok(initialPolicyVersion);
      assert.equal(initialPolicyVersion.content, INITIAL_MEMBER_CODE_OF_CONDUCT_CONTENT);
      const currentRegistrationConsents = {
        terms: {
          agreed: true,
          policyVersion: CURRENT_TERMS_VERSION,
          purpose: "account_terms",
        },
        privacy: {
          agreed: true,
          policyVersion: originalPrivacyPolicy.version,
          purpose: "account_privacy",
        },
        codeOfConduct: {
          read: true,
          agreed: true,
          policyVersion: publishedPolicy.version,
          purpose: "account_code_of_conduct",
        },
        codeOfConductProcedure: {
          agreed: true,
          policyVersion: publishedPolicy.version,
          purpose: "account_code_of_conduct_procedure",
        },
      };

      const weakRegistration = await request("/api/auth/register", {
        method: "POST",
        body: {
          name: "Weak Password",
          email: `weak-${suffix}@example.test`,
          password: "short",
          userType: "staff",
        },
      });
      assert.equal(weakRegistration.status, 400);
      assert.equal(JSON.stringify(weakRegistration.body).includes("short"), false);

      const missingConsentRegistration = await request("/api/auth/register", {
        method: "POST",
        body: {
          name: "Missing Consent",
          email: `missing-consent-${suffix}@example.test`,
          password: "strong-password",
          userType: "staff",
        },
      });
      assert.equal(missingConsentRegistration.status, 400);

      const missingConductRegistration = await request("/api/auth/register", {
        method: "POST",
        body: {
          name: "Missing Conduct Consent",
          email: `missing-conduct-${suffix}@example.test`,
          password: "strong-password",
          userType: "company",
          companyData: { companyName: "미동의 회사", business: "무역" },
          consents: {
            terms: currentRegistrationConsents.terms,
            privacy: currentRegistrationConsents.privacy,
          },
        },
      });
      assert.equal(missingConductRegistration.status, 400);

      const missingConductConfirmationRegistration = await request("/api/auth/register", {
        method: "POST",
        body: {
          name: "Missing Conduct Confirmation",
          email: `missing-conduct-confirmation-${suffix}@example.test`,
          password: "strong-password",
          userType: "staff",
          consents: {
            terms: currentRegistrationConsents.terms,
            privacy: currentRegistrationConsents.privacy,
            codeOfConductProcedure: currentRegistrationConsents.codeOfConductProcedure,
          },
        },
      });
      assert.equal(missingConductConfirmationRegistration.status, 400);

      const missingProcedureConsentRegistration = await request("/api/auth/register", {
        method: "POST",
        body: {
          name: "Missing Procedure Consent",
          email: `missing-procedure-consent-${suffix}@example.test`,
          password: "strong-password",
          userType: "company",
          companyData: { companyName: "절차 미동의 회사", business: "무역" },
          consents: {
            terms: currentRegistrationConsents.terms,
            privacy: currentRegistrationConsents.privacy,
            codeOfConduct: currentRegistrationConsents.codeOfConduct,
          },
        },
      });
      assert.equal(missingProcedureConsentRegistration.status, 400);

      const mismatchedConductRegistration = await request("/api/auth/register", {
        method: "POST",
        body: {
          name: "Mismatched Conduct Consent",
          email: `mismatched-conduct-${suffix}@example.test`,
          password: "strong-password",
          userType: "staff",
          consents: {
            ...currentRegistrationConsents,
            codeOfConductProcedure: {
              ...currentRegistrationConsents.codeOfConductProcedure,
              policyVersion: publishedPolicy.version + 1,
            },
          },
        },
      });
      assert.equal(mismatchedConductRegistration.status, 400);

      const stalePolicyVersion = Math.max(0, publishedPolicy.version - 1);
      for (const [userType, companyData] of [
        ["staff", undefined],
        ["company", { companyName: "구버전 동의 회사", business: "무역" }],
      ] as const) {
        const staleConductRegistration = await request("/api/auth/register", {
          method: "POST",
          body: {
            name: "Stale Conduct Consent",
            email: `stale-conduct-${suffix}@example.test`,
            password: "strong-password",
            userType,
            ...(companyData ? { companyData } : {}),
            consents: {
              ...currentRegistrationConsents,
              codeOfConduct: {
                ...currentRegistrationConsents.codeOfConduct,
                policyVersion: stalePolicyVersion,
              },
              codeOfConductProcedure: {
                ...currentRegistrationConsents.codeOfConductProcedure,
                policyVersion: stalePolicyVersion,
              },
            },
          },
        });
        assert.equal(
          staleConductRegistration.status,
          publishedPolicy.version > 1 ? 409 : 400,
        );
      }

      const consentedRegistration = await request("/api/auth/register", {
        method: "POST",
        body: {
          name: "Consented User",
          email: `consented-${suffix}@example.test`,
          password: "strong-password",
          userType: "staff",
          consents: currentRegistrationConsents,
        },
      });
      assert.equal(consentedRegistration.status, 200);
      consentedRegistrationUserId = (
        consentedRegistration.body as { user: { id: string } }
      ).user.id;
      const registrationEvidence = await db
        .select({
          purpose: consentEvidence.purpose,
          policyVersion: consentEvidence.policyVersion,
          consentedAt: consentEvidence.consentedAt,
        })
        .from(consentEvidence)
        .where(eq(consentEvidence.userId, consentedRegistrationUserId));
      assert.deepEqual(
        registrationEvidence
          .map(({ purpose, policyVersion }) => ({ purpose, policyVersion }))
          .sort((left, right) => left.purpose.localeCompare(right.purpose)),
        [
          { purpose: "account_code_of_conduct", policyVersion: String(publishedPolicy.version) },
          { purpose: "account_code_of_conduct_procedure", policyVersion: String(publishedPolicy.version) },
          { purpose: "account_privacy", policyVersion: INITIAL_PRIVACY_POLICY_VERSION },
          { purpose: "account_terms", policyVersion: CURRENT_TERMS_VERSION },
        ].sort((left, right) => left.purpose.localeCompare(right.purpose)),
      );
      assert.ok(registrationEvidence.every(({ consentedAt }) => consentedAt instanceof Date));

      const companyRegistration = await request("/api/auth/register", {
        method: "POST",
        body: {
          name: "Consented Company",
          email: `company-consented-${suffix}@example.test`,
          password: "strong-password",
          userType: "company",
          companyData: {
            companyName: "동의한 회사",
            business: "무역",
            contactEmail: `company-contact-${suffix}@example.test`,
          },
          consents: currentRegistrationConsents,
        },
      });
      assert.equal(companyRegistration.status, 200);
      companyRegistrationUserId = (companyRegistration.body as { user: { id: string } }).user.id;
      const companyRegistrationEvidence = await db
        .select({
          purpose: consentEvidence.purpose,
          policyVersion: consentEvidence.policyVersion,
        })
        .from(consentEvidence)
        .where(eq(consentEvidence.userId, companyRegistrationUserId));
      assert.equal(companyRegistrationEvidence.length, 4);
      assert.ok(companyRegistrationEvidence.every((entry) =>
        entry.policyVersion === String(publishedPolicy.version) ||
        entry.purpose === "account_terms" ||
        entry.purpose === "account_privacy",
      ));

      privacyPolicyTestVersion = `test-${suffix}`;
      const nextPrivacyContent = originalPrivacyPolicy.content.replace(
        /^버전:\s*.*$/m,
        `버전: ${privacyPolicyTestVersion}`,
      );
      const privacyPublisherToken = issueAuthToken(admin, process.env.SESSION_SECRET!);
      const publishPrivacyPolicy = await request("/api/admin/policies/privacy/publish", {
        token: privacyPublisherToken,
        method: "POST",
        body: {
          version: privacyPolicyTestVersion,
          effectiveDate: originalPrivacyPolicy.effectiveDate,
          content: nextPrivacyContent,
        },
      });
      assert.equal(publishPrivacyPolicy.status, 200);
      const changedPrivacyPolicyResponse = await request("/api/policies/privacy");
      assert.equal(changedPrivacyPolicyResponse.status, 200);
      assert.equal(
        (changedPrivacyPolicyResponse.body as { version: string }).version,
        privacyPolicyTestVersion,
      );
      assert.equal(
        (changedPrivacyPolicyResponse.body as { content: string }).content,
        nextPrivacyContent,
      );

      const oldPrivacyPolicyVersionResponse = await request(
        `/api/admin/policies/privacy/versions/${encodeURIComponent(originalPrivacyPolicy.version)}`,
        { token: privacyPublisherToken },
      );
      assert.equal(oldPrivacyPolicyVersionResponse.status, 200);
      assert.equal(
        (oldPrivacyPolicyVersionResponse.body as { content: string }).content,
        originalPrivacyPolicy.content,
      );

      const stalePrivacyRegistration = await request("/api/auth/register", {
        method: "POST",
        body: {
          name: "Stale Privacy Consent",
          email: `stale-privacy-${suffix}@example.test`,
          password: "strong-password",
          userType: "staff",
          consents: {
            ...currentRegistrationConsents,
            privacy: {
              ...currentRegistrationConsents.privacy,
              policyVersion: originalPrivacyPolicy.version,
            },
          },
        },
      });
      assert.equal(stalePrivacyRegistration.status, 409);
      currentRegistrationConsents.privacy.policyVersion = privacyPolicyTestVersion;

      const currentPrivacyRegistration = await request("/api/auth/register", {
        method: "POST",
        body: {
          name: "Current Privacy Consent",
          email: `current-privacy-${suffix}@example.test`,
          password: "strong-password",
          userType: "staff",
          consents: {
            ...currentRegistrationConsents,
            privacy: {
              ...currentRegistrationConsents.privacy,
              policyVersion: privacyPolicyTestVersion,
            },
          },
        },
      });
      assert.equal(currentPrivacyRegistration.status, 200);
      privacyPolicyTestUserId = (currentPrivacyRegistration.body as { user: { id: string } }).user.id;
      const [currentPrivacyEvidence] = await db
        .select({ policyVersion: consentEvidence.policyVersion })
        .from(consentEvidence)
        .where(and(
          eq(consentEvidence.userId, privacyPolicyTestUserId),
          eq(consentEvidence.purpose, "account_privacy"),
        ))
        .limit(1);
      assert.equal(currentPrivacyEvidence?.policyVersion, privacyPolicyTestVersion);

      const inquiryEmail = `privacy-version-${suffix}@example.test`;
      const currentPrivacyInquiry = await request("/api/inquiries", {
        method: "POST",
        body: {
          category: "membership",
          name: "Privacy Version Inquiry",
          email: inquiryEmail,
          subject: "Privacy policy version test",
          message: "Consent version consistency test",
          privacyConsent: {
            agreed: true,
            policyVersion: privacyPolicyTestVersion,
            purpose: "inquiry_privacy",
          },
        },
      });
      assert.equal(currentPrivacyInquiry.status, 201);
      const [privacyInquiry] = await db
        .select()
        .from(inquiries)
        .where(eq(inquiries.email, inquiryEmail))
        .limit(1);
      assert.ok(privacyInquiry);
      privacyPolicyTestInquiryId = privacyInquiry.id;
      const [inquiryPrivacyEvidence] = await db
        .select({ policyVersion: consentEvidence.policyVersion })
        .from(consentEvidence)
        .where(and(
          eq(consentEvidence.inquiryId, privacyInquiry.id),
          eq(consentEvidence.purpose, "inquiry_privacy"),
        ))
        .limit(1);
      assert.equal(inquiryPrivacyEvidence?.policyVersion, privacyPolicyTestVersion);

      const stalePrivacyInquiry = await request("/api/inquiries", {
        method: "POST",
        body: {
          category: "membership",
          name: "Stale Privacy Version Inquiry",
          email: `stale-privacy-${suffix}@example.test`,
          subject: "Privacy policy version test",
          message: "Old consent must be rejected",
          privacyConsent: {
            agreed: true,
            policyVersion: originalPrivacyPolicy.version,
            purpose: "inquiry_privacy",
          },
        },
      });
      assert.equal(stalePrivacyInquiry.status, 409);

      const initialToken = issueAuthToken(user, process.env.SESSION_SECRET!);
      const profileEmail = `profile-${suffix}@example.test`;
      const profileEmailChange = await request("/api/auth/profile", {
        token: initialToken,
        method: "PATCH",
        body: { email: `  ${profileEmail.toUpperCase()}  ` },
      });
      assert.equal(profileEmailChange.status, 200);
      assert.equal((profileEmailChange.body as { email: string }).email, profileEmail);
      assert.equal((await request("/api/auth/me", { token: initialToken })).status, 403);

      const login = await request("/api/auth/login", {
        method: "POST",
        body: {
          email: `  ${profileEmail.toUpperCase()}  `,
          password: "initial-password",
        },
      });
      assert.equal(login.status, 200);
      assert.ok(login.body && typeof login.body === "object");
      const loginBody = login.body as { user: Record<string, unknown>; token: string };
      assert.equal(loginBody.user.email, profileEmail);
      assert.equal("password" in loginBody.user, false);
      assert.equal(
        bcrypt.getRounds((await storage.getUser(user.id))!.password),
        BCRYPT_WORK_FACTOR,
      );
      const loginClaims = jwt.decode(loginBody.token) as Record<string, unknown>;
      assert.equal(loginClaims.id, user.id);
      assert.equal(typeof loginClaims.sv, "number");
      assert.equal("email" in loginClaims, false);
      assert.equal("role" in loginClaims, false);
      assert.equal((await request("/api/auth/me", { token: loginBody.token })).status, 200);
      assert.equal(
        (await request("/api/auth/me", {
          token: jwt.sign(
            { id: user.id, sv: (user.sessionVersion ?? 0) + 2 },
            process.env.SESSION_SECRET!,
            { algorithm: "HS256", expiresIn: "1h" },
          ),
        })).status,
        403,
      );
      assert.equal(
        (await request("/api/auth/me", {
          token: jwt.sign(
            { id: user.id, sv: user.sessionVersion ?? 0 },
            process.env.SESSION_SECRET!,
            { algorithm: "HS384", expiresIn: "1h" },
          ),
        })).status,
        403,
      );
      assert.equal(
        (await request("/api/auth/me", {
          token: jwt.sign(
            { sv: user.sessionVersion ?? 0 },
            process.env.SESSION_SECRET!,
            { algorithm: "HS256", expiresIn: "1h" },
          ),
        })).status,
        403,
      );
      assert.equal(
        (await request("/api/auth/me", {
          token: `${loginBody.token.slice(0, -1)}${loginBody.token.endsWith("a") ? "b" : "a"}`,
        })).status,
        403,
      );
      assert.equal(
        (await request("/api/auth/me", {
          token: jwt.sign(
            { id: user.id, sv: user.sessionVersion ?? 0 },
            process.env.SESSION_SECRET!,
            { algorithm: "HS256", expiresIn: -1 },
          ),
        })).status,
        403,
      );
      assert.equal(
        (await request("/api/posts?postType=news", {
          token: "not-a-jwt",
        })).status,
        200,
      );

      const duplicateRegistration = await request("/api/auth/register", {
        method: "POST",
        body: {
          name: "Duplicate Identity",
          email: ` ${profileEmail.toUpperCase()} `,
          password: "different-password",
          userType: "staff",
          consents: currentRegistrationConsents,
        },
      });
      assert.equal(duplicateRegistration.status, 400);
      assert.deepEqual(duplicateRegistration.body, { message: "User already exists" });

      const passwordChange = await request("/api/auth/profile", {
        token: loginBody.token,
        method: "PATCH",
        body: {
          currentPassword: "initial-password",
          newPassword: "replacement-password",
        },
      });
      assert.equal(passwordChange.status, 200);
      assert.equal((await request("/api/auth/me", { token: loginBody.token })).status, 403);

      const replacementLogin = await request("/api/auth/login", {
        method: "POST",
        body: { email: profileEmail, password: "replacement-password" },
      });
      assert.equal(replacementLogin.status, 200);
      const replacementToken = (replacementLogin.body as { token: string }).token;
      assert.equal((await request("/api/auth/logout", {
        token: replacementToken,
        method: "POST",
      })).status, 204);
      assert.equal((await request("/api/auth/me", { token: replacementToken })).status, 403);

      const adminToken = issueAuthToken(admin, process.env.SESSION_SECRET!);
      const userToken = issueAuthToken(user2, process.env.SESSION_SECRET!);
      const idempotentPolicyPublish = await request(
        "/api/admin/policies/member-code-of-conduct/publish",
        {
          token: adminToken,
          method: "POST",
          body: { content: publishedPolicy.content },
        },
      );
      assert.equal(idempotentPolicyPublish.status, 200);
      assert.equal(
        (idempotentPolicyPublish.body as { version: number }).version,
        publishedPolicy.version,
      );
      const policyVersionList = await request(
        "/api/admin/policies/member-code-of-conduct/versions",
        { token: adminToken },
      );
      assert.ok(
        (policyVersionList.body as { versions: Array<{ version: number }> }).versions
          .some(({ version }) => version === publishedPolicy.version),
      );
      const policyVersionDetail = await request(
        `/api/admin/policies/member-code-of-conduct/versions/${publishedPolicy.version}`,
        { token: adminToken },
      );
      assert.equal(policyVersionDetail.status, 200);
      assert.equal(
        (policyVersionDetail.body as { content: string }).content,
        publishedPolicy.content,
      );
      assert.equal(
        (await request(
          `/api/admin/policies/member-code-of-conduct/versions/${publishedPolicy.version}`,
          { token: userToken },
        )).status,
        403,
      );
      assert.equal(
        (await request("/api/admin/policies/member-code-of-conduct/publish", {
          token: userToken,
          method: "POST",
          body: { content: publishedPolicy.content },
        })).status,
        403,
      );
      const [policyPage] = await db
        .select({ id: posts.id })
        .from(posts)
        .where(eq(posts.slug, "member-code-of-conduct"))
        .limit(1);
      assert.ok(policyPage);
      assert.equal(
        (await request(`/api/posts/${policyPage.id}`, {
          token: adminToken,
          method: "PATCH",
          body: { status: "draft" },
        })).status,
        409,
      );
      const evidenceExport = await request(
        `/api/admin/users/${consentedRegistrationUserId}/consent-evidence/export`,
        { token: adminToken },
      );
      assert.equal(evidenceExport.status, 200);
      assert.ok(String(evidenceExport.body).includes("policy_content"));
      assert.ok(String(evidenceExport.body).includes(publishedPolicy.content.slice(0, 60)));
      const adminEmail = `admin-edited-${suffix}@example.test`;
      const adminEmailChange = await request(`/api/users/${user2.id}`, {
        token: adminToken,
        method: "PUT",
        body: { email: `  ${adminEmail.toUpperCase()}  ` },
      });
      assert.equal(adminEmailChange.status, 200);
      assert.equal((adminEmailChange.body as { email: string }).email, adminEmail);
      assert.equal((await request("/api/auth/me", { token: userToken })).status, 403);

      const refreshedAfterEmail = await storage.getUser(user2.id);
      assert.ok(refreshedAfterEmail);
      const userTokenAfterEmail = issueAuthToken(
        refreshedAfterEmail!,
        process.env.SESSION_SECRET!,
      );
      const roleChange = await request(`/api/users/${user2.id}`, {
        token: adminToken,
        method: "PUT",
        body: { role: "operator" },
      });
      assert.equal(roleChange.status, 200);
      assert.equal((await request("/api/auth/me", { token: userTokenAfterEmail })).status, 403);

      const refreshedUser2 = await storage.getUser(user2.id);
      assert.ok(refreshedUser2);
      const tokenBeforePasswordReset = issueAuthToken(
        refreshedUser2!,
        process.env.SESSION_SECRET!,
      );
      const weakPasswordReset = await request(`/api/users/${user2.id}/password-reset`, {
        token: adminToken,
        method: "POST",
        body: { password: "short" },
      });
      assert.equal(weakPasswordReset.status, 400);

      const passwordReset = await request(`/api/users/${user2.id}/password-reset`, {
        token: adminToken,
        method: "POST",
        body: { password: "admin-reset-password" },
      });
      assert.equal(passwordReset.status, 200);
      assert.equal((await request("/api/auth/me", { token: tokenBeforePasswordReset })).status, 403);
      assert.equal(
        (await request("/api/auth/login", {
          method: "POST",
          body: { email: adminEmail, password: "initial-password" },
        })).status,
        401,
      );
      assert.equal(
        (await request("/api/auth/login", {
          method: "POST",
          body: { email: adminEmail, password: "admin-reset-password" },
        })).status,
        200,
      );

      const filteredUsers = await request(
        `/api/users?search=${encodeURIComponent(adminEmail)}&role=operator&isActive=true`,
        { token: adminToken },
      );
      assert.equal(filteredUsers.status, 200);
      assert.deepEqual(
        (filteredUsers.body as { users: Array<{ id: string }> }).users.map(({ id }) => id),
        [user2.id],
      );

      const activeToken = issueAuthToken(
        (await storage.getUser(user2.id))!,
        process.env.SESSION_SECRET!,
      );
      const deactivation = await request(`/api/users/${user2.id}`, {
        token: adminToken,
        method: "PUT",
        body: { isActive: false },
      });
      assert.equal(deactivation.status, 200);
      assert.equal((await request("/api/auth/me", { token: activeToken })).status, 403);

      assert.equal(
        (await request(`/api/users/${admin.id}`, {
          token: adminToken,
          method: "PUT",
          body: { isActive: false },
        })).status,
        400,
      );
      assert.equal(
        (await request(`/api/users/${admin.id}`, {
          token: adminToken,
          method: "DELETE",
        })).status,
        400,
      );

      const deletion = await request(`/api/users/${user2.id}`, {
        token: adminToken,
        method: "DELETE",
      });
      assert.equal(deletion.status, 200);
      assert.equal(await storage.getUser(user2.id), undefined);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (privacyPolicyTestInquiryId) {
        await db.delete(consentEvidence)
          .where(eq(consentEvidence.inquiryId, privacyPolicyTestInquiryId));
        await db.delete(inquiries).where(eq(inquiries.id, privacyPolicyTestInquiryId));
      }
      if (privacyPolicyTestUserId) {
        await db.delete(consentEvidence)
          .where(eq(consentEvidence.userId, privacyPolicyTestUserId));
        await db.delete(users).where(eq(users.id, privacyPolicyTestUserId));
      }
      if (privacyPolicyTestVersion) {
        await db.delete(privacyPolicyVersions)
          .where(eq(privacyPolicyVersions.version, privacyPolicyTestVersion));
      }
      if (privacyPolicyTranslationId && originalPrivacyPolicy) {
        await db.update(postTranslations)
          .set({
            title: originalPrivacyPolicy.title,
            content: originalPrivacyPolicy.content,
            updatedAt: new Date(),
          })
          .where(eq(postTranslations.id, privacyPolicyTranslationId));
      }
      if (privacyPolicyPostId) {
        const newHistoryIds = (await db
          .select({ id: postTranslationHistory.id })
          .from(postTranslationHistory)
          .where(and(
            eq(postTranslationHistory.postId, privacyPolicyPostId),
            eq(postTranslationHistory.changedBy, admin.id),
          )))
          .map(({ id }) => id)
          .filter((id) => !originalPrivacyHistoryIds.includes(id));
        if (newHistoryIds.length > 0) {
          await db.delete(postTranslationHistory)
            .where(inArray(postTranslationHistory.id, newHistoryIds));
        }
      }
      if (consentedRegistrationUserId) {
        await db.delete(consentEvidenceAccessLog)
          .where(eq(consentEvidenceAccessLog.subjectId, consentedRegistrationUserId));
      }
      if (companyRegistrationUserId) {
        await db.delete(consentEvidenceAccessLog)
          .where(eq(consentEvidenceAccessLog.subjectId, companyRegistrationUserId));
        await db.delete(members)
          .where(eq(members.userId, companyRegistrationUserId));
      }
      await db.delete(users).where(inArray(users.id, [admin.id, user.id, user2.id]));
      if (consentedRegistrationUserId) {
        await db.delete(users).where(eq(users.id, consentedRegistrationUserId));
      }
      if (companyRegistrationUserId) {
        await db.delete(users).where(eq(users.id, companyRegistrationUserId));
      }
      if (temporaryPolicyVersion) {
        await db.delete(memberCodeOfConductVersions)
          .where(eq(memberCodeOfConductVersions.version, temporaryPolicyVersion));
      }
      if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = originalSessionSecret;
    }
  },
);

test(
  "consent evidence access history is administrator-only, filtered, paginated, and redacted",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const originalSessionSecret = process.env.SESSION_SECRET;
    if (!process.env.SESSION_SECRET) {
      process.env.SESSION_SECRET = `consent-history-test-${randomUUID()}`;
    }
    const suffix = randomUUID();
    const logIds = Array.from({ length: 5 }, () => randomUUID());
    const accountSubjectId = randomUUID();
    const secondAccountSubjectId = randomUUID();
    const secondInquirySubjectId = randomUUID();
    const [admin, member, deletedAdmin] = await Promise.all([
      storage.createUser({
        email: `consent-history-admin-${suffix}@example.test`,
        password: "test-password",
        name: "Consent History Admin",
        role: "admin",
        userType: "staff",
      }),
      storage.createUser({
        email: `consent-history-member-${suffix}@example.test`,
        password: "test-password",
        name: "Consent History Member",
        role: "user",
        userType: "staff",
      }),
      storage.createUser({
        email: `consent-history-deleted-${suffix}@example.test`,
        password: "test-password",
        name: "Deleted Consent History Admin",
        role: "admin",
        userType: "staff",
      }),
    ]);
    const [inquiry] = await db.insert(inquiries).values({
      category: "membership",
      name: "Private inquiry sender",
      email: `private-inquiry-${suffix}@example.test`,
      phone: "010-0000-0000",
      subject: "Private inquiry subject",
      message: "Private inquiry message with password=should-not-appear",
    }).returning();
    const accessedAt = [
      new Date("2026-09-16T03:00:00.000Z"),
      new Date("2026-09-16T02:00:00.000Z"),
      new Date("2026-09-16T02:00:00.000Z"),
      new Date("2026-09-16T01:00:00.000Z"),
      new Date("2026-09-16T00:00:00.000Z"),
    ];
    const logRows = [
      {
        id: logIds[0],
        adminUserId: admin.id,
        subjectType: "inquiry" as const,
        subjectId: inquiry.id,
        action: "export" as const,
        accessedAt: accessedAt[0],
      },
      {
        id: logIds[1],
        adminUserId: deletedAdmin.id,
        subjectType: "inquiry" as const,
        subjectId: inquiry.id,
        action: "view" as const,
        accessedAt: accessedAt[1],
      },
      {
        id: logIds[2],
        adminUserId: admin.id,
        subjectType: "account" as const,
        subjectId: accountSubjectId,
        action: "view" as const,
        accessedAt: accessedAt[2],
      },
      {
        id: logIds[3],
        adminUserId: admin.id,
        subjectType: "account" as const,
        subjectId: secondAccountSubjectId,
        action: "export" as const,
        accessedAt: accessedAt[3],
      },
      {
        id: logIds[4],
        adminUserId: admin.id,
        subjectType: "inquiry" as const,
        subjectId: secondInquirySubjectId,
        action: "view" as const,
        accessedAt: accessedAt[4],
      },
    ];
    await db.insert(consentEvidenceAccessLog).values(logRows);
    await db.delete(users).where(eq(users.id, deletedAdmin.id));

    const [{ registerRoutes }] = await Promise.all([import("./routes")]);
    const app = express();
    app.use(express.json());
    const server = await registerRoutes(app);
    const tokenFor = (user: { id: string; sessionVersion: number | null }) =>
      issueAuthToken(user, process.env.SESSION_SECRET!);
    const request = async (path: string, token?: string) => {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
        headers: token ? { Cookie: `auth_session=${token}` } : undefined,
      });
      const responseText = await response.text();
      let body: Record<string, any>;
      try {
        body = JSON.parse(responseText);
      } catch {
        body = { message: responseText };
      }
      return {
        status: response.status,
        body,
      };
    };
    const adminToken = tokenFor(admin);
    const memberToken = tokenFor(member);
    const expectedEntry = (row: typeof logRows[number]) => ({
      adminUserId: row.adminUserId === deletedAdmin.id ? null : row.adminUserId,
      subjectType: row.subjectType,
      subjectId: row.subjectId,
      action: row.action,
      accessedAt: row.accessedAt.toISOString(),
      id: row.id,
      retentionHoldUntil: row.retentionHoldUntil?.toISOString() ?? null,
    });
    const orderedRows = [...logRows].sort((left, right) =>
      right.accessedAt.getTime() - left.accessedAt.getTime()
      || right.id.localeCompare(left.id));

    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, resolve);
      });

      assert.equal((await request("/api/admin/consent-evidence/access-log")).status, 401);
      assert.equal(
        (await request("/api/admin/consent-evidence/access-log", memberToken)).status,
        403,
      );

      const firstPage = await request(
        "/api/admin/consent-evidence/access-log?page=1&limit=2",
        adminToken,
      );
      assert.equal(firstPage.status, 200);
      assert.deepEqual(firstPage.body, {
        entries: orderedRows.slice(0, 2).map(expectedEntry),
        total: logRows.length,
        page: 1,
        totalPages: 3,
      });

      const secondPage = await request(
        "/api/admin/consent-evidence/access-log?page=2&limit=2",
        adminToken,
      );
      assert.equal(secondPage.status, 200);
      assert.deepEqual(
        secondPage.body.entries,
        orderedRows.slice(2, 4).map(expectedEntry),
      );

      for (const [query, rows] of [
        ["subjectType=account", logRows.filter((row) => row.subjectType === "account")],
        [`subjectId=${inquiry.id}`, logRows.filter((row) => row.subjectId === inquiry.id)],
        ["action=view", logRows.filter((row) => row.action === "view")],
      ] as const) {
        const filtered = await request(
          `/api/admin/consent-evidence/access-log?${query}`,
          adminToken,
        );
        assert.equal(filtered.status, 200);
        assert.deepEqual(
          filtered.body.entries,
          [...rows].sort((left, right) =>
            right.accessedAt.getTime() - left.accessedAt.getTime()
            || right.id.localeCompare(left.id)).map(expectedEntry),
        );
        assert.equal(filtered.body.total, rows.length);
      }

      const serialized = JSON.stringify(firstPage.body);
      for (const forbidden of [
        "Private inquiry message",
        `private-inquiry-${suffix}@example.test`,
        "password=should-not-appear",
        "Consent History Admin",
        "Deleted Consent History Admin",
      ]) {
        assert.equal(serialized.includes(forbidden), false, `leaked ${forbidden}`);
      }

      const deletedAdminEntry = await request(
        `/api/admin/consent-evidence/access-log?subjectId=${inquiry.id}&action=view`,
        adminToken,
      );
      assert.deepEqual(deletedAdminEntry.body.entries, [
        expectedEntry(logRows[1]),
      ]);
      assert.equal(deletedAdminEntry.body.entries[0].adminUserId, null);
      assert.deepEqual(Object.keys(deletedAdminEntry.body.entries[0]).sort(), [
        "accessedAt",
        "action",
        "adminUserId",
        "id",
        "retentionHoldUntil",
        "subjectId",
        "subjectType",
      ]);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()));
      await db.delete(consentEvidenceAccessLog).where(inArray(
        consentEvidenceAccessLog.id,
        logIds,
      ));
      await db.delete(inquiries).where(eq(inquiries.id, inquiry.id));
      await db.delete(users).where(inArray(users.id, [admin.id, member.id]));
      if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = originalSessionSecret;
    }
  },
);

test(
  "personal data export is scoped and account closure reauthenticates and anonymizes atomically",
  { skip: !databaseAvailable },
  async () => {
    const { db, storage } = await getDatabase();
    const originalSessionSecret = process.env.SESSION_SECRET;
    if (!process.env.SESSION_SECRET) {
      process.env.SESSION_SECRET = `privacy-lifecycle-test-${randomUUID()}`;
    }
    const suffix = randomUUID();
    const user = await storage.createUser({
      email: `privacy-user-${suffix}@example.test`,
      password: "privacy-password",
      name: "Privacy User",
      userType: "company",
    });
    const [member] = await db.insert(members).values({
      userId: user.id,
      companyName: "Private Company",
      companyNameEn: "Private Company EN",
      industry: "Testing",
      country: "Korea",
      city: "Seoul",
      address: "Private address",
      contactPerson: "Private Contact",
      contactEmail: `private-contact-${suffix}@example.test`,
      contactPhone: "010-1234-5678",
      membershipStatus: "active",
      membershipLevel: "regular",
      isPublic: false,
    }).returning();
    const [event] = await db.insert(posts).values({
      postType: "event",
      status: "published",
      visibility: "public",
      slug: `privacy-event-${suffix}`,
      primaryLocale: "ko",
      authorId: user.id,
    }).returning();
    await db.insert(postTranslations).values({
      postId: event.id,
      locale: "ko",
      title: "Private Event",
    });
    await db.insert(postMeta).values([
      { postId: event.id, key: EVENT_META_KEYS.eventDate, valueTimestamp: new Date("2026-10-01T09:00:00.000Z") },
      { postId: event.id, key: EVENT_META_KEYS.location, valueText: "Seoul" },
    ]);
    const [registration] = await db.insert(eventRegistrations).values({
      eventId: event.id,
      userId: user.id,
      attendeeName: "Private Attendee",
      attendeeEmail: `private-attendee-${suffix}@example.test`,
      attendeePhone: "010-0000-0000",
      companyName: "Private Company",
      status: "attended",
      paymentStatus: "paid",
    }).returning();
    const [history] = await db.insert(postTranslationHistory).values({
      postId: event.id,
      locale: "ko",
      changedBy: user.id,
      changedByName: user.name,
    }).returning();
    const surveyId = `privacy-survey-${suffix}`;
    await db.insert(surveySettings).values({
      id: surveyId,
      title: "Privacy survey",
      description: "Operational survey",
      isActive: false,
      updatedBy: user.id,
    });
    const [surveyHistory] = await db.insert(surveySettingsHistory).values({
      surveySettingsId: surveyId,
      version: 1,
      title: "Privacy survey",
      description: "Operational survey",
      isActive: false,
      changedBy: user.id,
      changedByName: user.name,
    }).returning();
    const inquiry = await storage.createInquiry({
      category: "event",
      name: "Privacy inquiry",
      email: `privacy-inquiry-${suffix}@example.test`,
      phone: null,
      companyName: null,
      subject: "Privacy history",
      message: "Keep the operational reply.",
    });
    await storage.createInquiryReply({
      inquiryId: inquiry.id,
      respondedBy: user.id,
      message: "Operational reply",
    });

    const [{ registerRoutes }] = await Promise.all([import("./routes")]);
    const app = express();
    app.use(express.json());
    const server = await registerRoutes(app);
    const token = issueAuthToken(user, process.env.SESSION_SECRET!);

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
        const responseText = await response.text();
        let body: unknown = responseText;
        try {
          body = JSON.parse(responseText);
        } catch {
          // Empty responses are valid for some endpoints.
        }
        return { status: response.status, body };
      };

      assert.equal((await request("/api/auth/data-export")).status, 401);
      const exported = await request("/api/auth/data-export", { token });
      assert.equal(exported.status, 200);
      assert.equal(exported.body.account.name, "Privacy User");
      assert.equal(exported.body.member.companyName, "Private Company");
      assert.equal(exported.body.registrations[0].event.title, "Private Event");
      assert.equal(exported.body.registrations[0].event.location, "Seoul");
      assert.equal("password" in exported.body.account, false);
      assert.equal("sessionVersion" in exported.body.account, false);
      assert.equal("permissions" in exported.body, false);
      assert.equal("attendeeEmail" in exported.body.registrations[0], false);

      const wrongPassword = await request("/api/auth/close-account", {
        token,
        method: "POST",
        body: { currentPassword: "wrong-password", confirmation: "계정을 폐쇄합니다" },
      });
      assert.equal(wrongPassword.status, 401);
      const wrongConfirmation = await request("/api/auth/close-account", {
        token,
        method: "POST",
        body: { currentPassword: "privacy-password", confirmation: "close" },
      });
      assert.equal(wrongConfirmation.status, 400);

      const closed = await request("/api/auth/close-account", {
        token,
        method: "POST",
        body: { currentPassword: "privacy-password", confirmation: "계정을 폐쇄합니다" },
      });
      assert.equal(closed.status, 200);
      assert.equal((await request("/api/auth/me", { token })).status, 403);
      assert.equal(
        (await request("/api/auth/login", {
          method: "POST",
          body: { email: user.email, password: "privacy-password" },
        })).status,
        401,
      );
      assert.equal(await storage.getMemberByUserId(user.id), undefined);
      const [closedRegistration] = await db
        .select()
        .from(eventRegistrations)
        .where(eq(eventRegistrations.id, registration.id));
      assert.equal(closedRegistration.userId, null);
      assert.equal(closedRegistration.attendeeName, "탈퇴한 회원");
      assert.equal(closedRegistration.attendeeEmail, "withdrawn@invalid.local");
      const [closedPost] = await db.select().from(posts).where(eq(posts.id, event.id));
      assert.equal(closedPost.authorId, null);
      const [closedHistory] = await db
        .select()
        .from(postTranslationHistory)
        .where(eq(postTranslationHistory.id, history.id));
      assert.equal(closedHistory.changedBy, null);
      assert.equal(closedHistory.changedByName, "탈퇴한 사용자");
      const [closedSurveyHistory] = await db
        .select()
        .from(surveySettingsHistory)
        .where(eq(surveySettingsHistory.id, surveyHistory.id));
      assert.equal(closedSurveyHistory.changedBy, null);
      assert.equal(closedSurveyHistory.changedByName, "탈퇴한 사용자");
      const inquiryWithReply = await storage.getInquiryWithReplies(inquiry.id);
      assert.equal(inquiryWithReply?.replies[0].responder?.name, "탈퇴한 회원");
      assert.equal(inquiryWithReply?.replies[0].responder?.email, undefined);

    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.delete(inquiries).where(eq(inquiries.id, inquiry.id));
      await db.delete(eventRegistrations).where(eq(eventRegistrations.id, registration.id));
      await db.delete(posts).where(eq(posts.id, event.id));
      await db.delete(surveySettingsHistory).where(eq(surveySettingsHistory.id, surveyHistory.id));
      await db.delete(surveySettings).where(eq(surveySettings.id, surveyId));
      await db.delete(members).where(eq(members.id, member.id));
      await db.delete(users).where(eq(users.id, user.id));
      if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = originalSessionSecret;
    }
  },
);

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

test("survey settings validate external links and enforce member visibility", async (t) => {
  assert.throws(() => surveySettingsSchema.parse({
    title: "Survey",
    description: "Description",
    externalUrl: "http://forms.example.test/survey",
    isActive: true,
  }));
  assert.throws(() => surveySettingsSchema.parse({
    title: "",
    description: "",
    externalUrl: "",
    isActive: true,
  }));
  assert.throws(() => surveySettingsSchema.parse({
    title: "Scheduled survey",
    description: "Description",
    externalUrl: "https://forms.example.test/survey",
    isActive: true,
    startsAt: "2026-09-01T00:00:00.000Z",
    endsAt: null,
  }));
  assert.throws(() => surveySettingsSchema.parse({
    title: "Scheduled survey",
    description: "Description",
    externalUrl: "https://forms.example.test/survey",
    isActive: true,
    startsAt: "2026-09-02T00:00:00.000Z",
    endsAt: "2026-09-01T00:00:00.000Z",
  }));

  const boundaryStart = new Date("2026-09-01T00:00:00.000Z");
  const boundaryEnd = new Date("2026-09-02T00:00:00.000Z");
  const scheduledSettings = {
    isActive: true,
    startsAt: boundaryStart,
    endsAt: boundaryEnd,
  };
  assert.equal(getSurveyStatus({ ...scheduledSettings, isActive: false }, boundaryStart), "inactive");
  assert.equal(getSurveyStatus(scheduledSettings, new Date(boundaryStart.getTime() - 1)), "upcoming");
  assert.equal(isSurveyVisible(scheduledSettings, boundaryStart), true);
  assert.equal(isSurveyVisible(scheduledSettings, new Date(boundaryEnd.getTime() - 1)), true);
  assert.equal(getSurveyStatus(scheduledSettings, boundaryEnd), "ended");
  assert.equal(isSurveyVisible({ isActive: true, startsAt: null, endsAt: null }, boundaryEnd), true);

  if (!databaseAvailable) {
    t.skip("DATABASE_URL is not configured");
    return;
  }

  const { db, storage } = await getDatabase();
  const originalSessionSecret = process.env.SESSION_SECRET;
  if (!process.env.SESSION_SECRET) {
    process.env.SESSION_SECRET = `survey-settings-test-${randomUUID()}`;
  }
  const suffix = randomUUID();
  const originalSettings = await storage.getSurveySettings();
  const originalHistory = await db
    .select()
    .from(surveySettingsHistory)
    .where(eq(surveySettingsHistory.surveySettingsId, "default"));
  await db
    .delete(surveySettingsHistory)
    .where(eq(surveySettingsHistory.surveySettingsId, "default"));
  await db.delete(surveySettings).where(eq(surveySettings.id, "default"));
  let createdSurveyId: string | undefined;
  const admin = await storage.createUser({
    email: `survey-admin-${suffix}@example.test`,
    password: "test-password",
    name: "Survey Admin",
    role: "admin",
    userType: "staff",
  });
  const operator = await storage.createUser({
    email: `survey-operator-${suffix}@example.test`,
    password: "test-password",
    name: "Survey Operator",
    role: "operator",
    userType: "staff",
  });
  const member = await storage.createUser({
    email: `survey-member-${suffix}@example.test`,
    password: "test-password",
    name: "Survey Member",
    userType: "staff",
  });
  await storage.updateUserAuthorization(operator.id, {}, "operator");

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
      const responseText = await response.text();
      let body: unknown = responseText;
      try {
        body = JSON.parse(responseText);
      } catch {
        // Express uses plain text for its default 401 response.
      }
      return { status: response.status, body };
    };
    const adminToken = issueAuthToken(admin, process.env.SESSION_SECRET!);
    const operatorToken = issueAuthToken(operator, process.env.SESSION_SECRET!);
    const memberToken = issueAuthToken(member, process.env.SESSION_SECRET!);
    const activeSettings = {
      title: "회원 의견 조사",
      description: "협회 서비스 개선을 위한 설문입니다.",
      externalUrl: "https://forms.example.com/survey",
      displayOrder: 10,
      isActive: true,
    };

    assert.equal((await request("/api/survey")).status, 401);
    assert.equal((await request("/api/admin/survey", { token: memberToken })).status, 403);
    assert.equal((await request("/api/admin/survey", { token: operatorToken })).status, 200);

    const invalidUpdate = await request("/api/admin/survey", {
      token: operatorToken,
      method: "PUT",
      body: { ...activeSettings, externalUrl: "javascript:alert(1)" },
    });
    assert.equal(invalidUpdate.status, 400);

    const operatorUpdate = await request("/api/admin/survey", {
      token: operatorToken,
      method: "PUT",
      body: activeSettings,
    });
    assert.equal(operatorUpdate.status, 200);

    const memberSurvey = await request("/api/survey", { token: memberToken });
    assert.equal(memberSurvey.status, 200);
    assert.equal(Array.isArray(memberSurvey.body), true);
    assert.deepEqual(memberSurvey.body, [{
      id: "default",
      title: activeSettings.title,
      description: activeSettings.description,
      externalUrl: activeSettings.externalUrl,
      isActive: true,
    }]);
    assert.equal("updatedBy" in (memberSurvey.body[0] as Record<string, unknown>), false);

    const anonymousHomeSurveys = await request("/api/surveys");
    assert.equal(anonymousHomeSurveys.status, 200);
    assert.deepEqual(anonymousHomeSurveys.body, [{
      id: "default",
      title: activeSettings.title,
      description: activeSettings.description,
      isActive: true,
    }]);
    assert.equal("externalUrl" in (anonymousHomeSurveys.body[0] as Record<string, unknown>), false);

    const authenticatedHomeSurveys = await request("/api/surveys", { token: memberToken });
    assert.equal(authenticatedHomeSurveys.status, 200);
    assert.deepEqual(authenticatedHomeSurveys.body, [{
      id: "default",
      title: activeSettings.title,
      description: activeSettings.description,
      externalUrl: activeSettings.externalUrl,
      isActive: true,
    }]);

    const adminSurvey = await request("/api/admin/survey", { token: adminToken });
    assert.equal(adminSurvey.status, 200);
    assert.equal(adminSurvey.body.surveys.length, 1);
    assert.equal(adminSurvey.body.surveys[0].updatedBy, operator.id);
    assert.equal(adminSurvey.body.surveys[0].displayOrder, activeSettings.displayOrder);

    const secondSurvey = await request("/api/admin/survey", {
      token: adminToken,
      method: "POST",
      body: {
        title: "두 번째 설문",
        description: "추가 의견을 받습니다.",
        externalUrl: "https://forms.example.com/second",
        displayOrder: 1,
        isActive: true,
      },
    });
    assert.equal(secondSurvey.status, 201);
    const secondSurveyId = secondSurvey.body.id;
    createdSurveyId = secondSurveyId;
    assert.notEqual(secondSurveyId, "default");
    const orderedSurveys = await request("/api/survey", { token: memberToken });
    assert.deepEqual(orderedSurveys.body.map((survey: { id: string }) => survey.id), [secondSurveyId, "default"]);

    const futureStart = new Date(Date.now() + 60_000);
    const futureEnd = new Date(Date.now() + 120_000);
    const futureUpdate = await request("/api/admin/survey", {
      token: operatorToken,
      method: "PUT",
      body: {
        ...activeSettings,
        startsAt: futureStart.toISOString(),
        endsAt: futureEnd.toISOString(),
      },
    });
    assert.equal(futureUpdate.status, 200);
    assert.deepEqual((await request("/api/survey", { token: memberToken })).body, [orderedSurveys.body[0]]);

    const activeStart = new Date(Date.now() - 60_000);
    const activeEnd = new Date(Date.now() + 60_000);
    const scheduledUpdate = await request("/api/admin/survey", {
      token: adminToken,
      method: "PUT",
      body: {
        ...activeSettings,
        startsAt: activeStart.toISOString(),
        endsAt: activeEnd.toISOString(),
      },
    });
    assert.equal(scheduledUpdate.status, 200);
    const scheduledSurvey = await request("/api/survey", { token: memberToken });
    assert.equal(scheduledSurvey.status, 200);
    const scheduledDefault = scheduledSurvey.body.find((survey: { id: string }) => survey.id === "default");
    assert.equal(scheduledDefault.startsAt, activeStart.toISOString());
    assert.equal(scheduledDefault.endsAt, activeEnd.toISOString());
    assert.equal("updatedBy" in (scheduledDefault as Record<string, unknown>), false);

    const endedUpdate = await request("/api/admin/survey", {
      token: adminToken,
      method: "PUT",
      body: {
        ...activeSettings,
        startsAt: new Date(Date.now() - 120_000).toISOString(),
        endsAt: new Date(Date.now() - 60_000).toISOString(),
      },
    });
    assert.equal(endedUpdate.status, 200);
    assert.deepEqual((await request("/api/survey", { token: memberToken })).body, [orderedSurveys.body[0]]);

    const periodlessUpdate = await request("/api/admin/survey", {
      token: operatorToken,
      method: "PUT",
      body: { ...activeSettings, startsAt: null, endsAt: null },
    });
    assert.equal(periodlessUpdate.status, 200);
    const periodlessSurveys = (await request("/api/survey", { token: memberToken })).body;
    assert.equal(periodlessSurveys.length, 2);
    assert.deepEqual(
      periodlessSurveys.find((survey: { id: string }) => survey.id === "default"),
      {
        id: "default",
        title: activeSettings.title,
        description: activeSettings.description,
        externalUrl: activeSettings.externalUrl,
        isActive: true,
      },
    );

    const historyBeforeNoop = await request("/api/admin/survey/history?limit=2&page=1", {
      token: operatorToken,
    });
    assert.equal(historyBeforeNoop.status, 200);
    assert.equal(historyBeforeNoop.body.history.length, 2);
    assert.ok(historyBeforeNoop.body.total >= 5);
    assert.ok(historyBeforeNoop.body.history[0].version > historyBeforeNoop.body.history[1].version);
    assert.equal(historyBeforeNoop.body.history[0].changedBy, operator.id);
    assert.equal(historyBeforeNoop.body.history[0].changedByName, operator.name);
    assert.equal(
      (await request("/api/admin/survey/history", { token: memberToken })).status,
      403,
    );
    assert.equal(
      (await request("/api/admin/survey/history?limit=51", { token: adminToken })).status,
      400,
    );

    const noopUpdate = await request("/api/admin/survey", {
      token: adminToken,
      method: "PUT",
      body: { ...activeSettings, startsAt: null, endsAt: null },
    });
    assert.equal(noopUpdate.status, 200);
    const historyAfterNoop = await request("/api/admin/survey/history?limit=50&page=1", {
      token: adminToken,
    });
    assert.equal(historyAfterNoop.body.total, historyBeforeNoop.body.total);
    assert.equal(
      historyAfterNoop.body.history.at(-1).title,
      activeSettings.title,
    );

    const secondHistory = await request(
      `/api/admin/survey/history?surveyId=${secondSurveyId}&limit=50&page=1`,
      { token: adminToken },
    );
    assert.equal(secondHistory.status, 200);
    assert.equal(secondHistory.body.total, 1);
    assert.equal(secondHistory.body.history[0].title, "두 번째 설문");

    const deactivatedSecond = await request(`/api/admin/survey/${secondSurveyId}`, {
      token: operatorToken,
      method: "DELETE",
    });
    assert.equal(deactivatedSecond.status, 200);
    const remainingSurvey = await request("/api/survey", { token: memberToken });
    assert.equal(remainingSurvey.body.length, 1);
    assert.equal(remainingSurvey.body[0].id, "default");
    const adminAfterDeactivate = await request("/api/admin/survey?page=1&limit=50", { token: adminToken });
    assert.equal(adminAfterDeactivate.body.surveys.find((survey: { id: string }) => survey.id === secondSurveyId).isActive, false);

    const snapshotVersion = historyBeforeNoop.body.snapshotVersion;
    const newVersion = await request("/api/admin/survey", {
      token: adminToken,
      method: "PUT",
      body: {
        ...activeSettings,
        title: "새 버전 설문",
        startsAt: null,
        endsAt: null,
      },
    });
    assert.equal(newVersion.status, 200);
    const stableSecondPage = await request(
      `/api/admin/survey/history?limit=2&page=2&snapshotVersion=${snapshotVersion}`,
      { token: adminToken },
    );
    assert.equal(stableSecondPage.status, 200);
    assert.equal(stableSecondPage.body.total, historyBeforeNoop.body.total);
    assert.equal(
      stableSecondPage.body.history.some((entry: { version: number }) => entry.version > snapshotVersion),
      false,
    );

    await db.delete(users).where(eq(users.id, operator.id));
    const preservedActorHistory = await request("/api/admin/survey/history?limit=50&page=1", {
      token: adminToken,
    });
    const operatorEntry = preservedActorHistory.body.history.find(
      (entry: { changedByName: string }) => entry.changedByName === operator.name,
    );
    assert.ok(operatorEntry);
    assert.equal(operatorEntry.changedBy, null);
    assert.equal(operatorEntry.changedByName, operator.name);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()),
    );
    if (createdSurveyId) {
      await db.delete(surveySettingsHistory)
        .where(eq(surveySettingsHistory.surveySettingsId, createdSurveyId));
      await db.delete(surveySettings).where(eq(surveySettings.id, createdSurveyId));
    }
    await db
      .delete(surveySettingsHistory)
      .where(eq(surveySettingsHistory.surveySettingsId, "default"));
    await db.delete(surveySettings).where(eq(surveySettings.id, "default"));
    if (originalSettings) {
      await db.insert(surveySettings).values(originalSettings);
      if (originalHistory.length > 0) {
        await db.insert(surveySettingsHistory).values(originalHistory);
      }
    }
    await db.delete(users).where(inArray(users.id, [admin.id, operator.id, member.id]));
    if (originalSessionSecret === undefined) {
      delete process.env.SESSION_SECRET;
    } else {
      process.env.SESSION_SECRET = originalSessionSecret;
    }
  }
});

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

async function getDatabase() {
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

async function createPost(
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

function xmlEscape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function columnReference(index: number) {
  let value = "";
  let current = index + 1;
  while (current > 0) {
    const remainder = (current - 1) % 26;
    value = String.fromCharCode(65 + remainder) + value;
    current = Math.floor((current - 1) / 26);
  }
  return value;
}

function createMemberServiceWorkbook(rows: Array<Record<string, string>>) {
  const headers = Object.keys(rows[0]);
  const sheetRows = [headers, ...rows].map((row, rowIndex) => {
    const cells = headers.map((header, columnIndex) => {
      const value = row[header] ?? header;
      return `<c r="${columnReference(columnIndex)}${rowIndex + 1}"><v>${xmlEscape(value)}</v></c>`;
    }).join("");
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join("");
  const root = mkdtempSync(join(tmpdir(), "member-service-regression-"));
  const workbookPath = join(tmpdir(), `member-service-regression-${randomUUID()}.xlsx`);
  writeFileSync(join(root, "sheet.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`);
  writeFileSync(join(root, "content-types.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`);
  writeFileSync(join(root, "workbook.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  writeFileSync(join(root, "workbook-rels.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
  writeFileSync(join(root, "root-rels.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  execFileSync("mkdir", ["-p", join(root, "xl", "worksheets"), join(root, "xl", "_rels"), join(root, "_rels")]);
  execFileSync("mv", [join(root, "sheet.xml"), join(root, "xl", "worksheets", "sheet1.xml")]);
  execFileSync("mv", [join(root, "workbook.xml"), join(root, "xl", "workbook.xml")]);
  execFileSync("mv", [join(root, "workbook-rels.xml"), join(root, "xl", "_rels", "workbook.xml.rels")]);
  execFileSync("mv", [join(root, "root-rels.xml"), join(root, "_rels", ".rels")]);
  execFileSync("mv", [join(root, "content-types.xml"), join(root, "[Content_Types].xml")]);
  execFileSync("zip", ["-q", "-r", workbookPath, "."], { cwd: root });
  rmSync(root, { recursive: true, force: true });
  return workbookPath;
}

test(
  "member service directory only exposes reviewed, current records and preserves legacy member APIs",
  { skip: !databaseAvailable },
  async () => {
    const { db } = await getDatabase();
    const suffix = randomUUID();
    let importedBatchId: string | undefined;
    let importedSourceRecordKey: string | undefined;
    let adminUserId: string | undefined;
    let operatorUserId: string | undefined;
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const organizations = await db.insert(memberServiceOrganizations).values([
      {
        sourceSystem: "member-service-regression",
        sourceRecordKey: `${suffix}-visible-one`,
        organizationType: "company",
        baseCountry: "KR",
        baseRegion: "Seoul",
        chinaRegionFocus: "Sichuan",
        primaryDomain: `${suffix}-visible-one.example.test`,
        summaryKo: `Directory ${suffix}`,
        websiteUrl: "https://public.example.test/one",
        contactUrl: "https://public.example.test/contact",
        verificationStatus: "verified_official",
        lastVerifiedAt: now,
        nextReviewAt: tomorrow,
        isActive: true,
        publicApproved: true,
        reviewNote: `private-review-note-${suffix}`,
        sourceUrl: `https://private-source.example.test/${suffix}`,
      },
      {
        sourceSystem: "member-service-regression",
        sourceRecordKey: `${suffix}-visible-two`,
        organizationType: "company",
        baseCountry: "KR",
        baseRegion: "Busan",
        chinaRegionFocus: "Chongqing",
        primaryDomain: `${suffix}-visible-two.example.test`,
        summaryKo: `Directory ${suffix}`,
        verificationStatus: "verified_register",
        lastVerifiedAt: now,
        nextReviewAt: tomorrow,
        isActive: true,
        publicApproved: true,
      },
      {
        sourceSystem: "member-service-regression",
        sourceRecordKey: `${suffix}-visible-three`,
        organizationType: "nonprofit",
        baseCountry: "KR",
        baseRegion: "Daejeon",
        primaryDomain: `${suffix}-visible-three.example.test`,
        summaryKo: `Directory ${suffix}`,
        verificationStatus: "verified_official",
        nextReviewAt: null,
        isActive: true,
        publicApproved: true,
      },
      {
        sourceSystem: "member-service-regression",
        sourceRecordKey: `${suffix}-not-approved`,
        organizationType: "company",
        baseCountry: "KR",
        primaryDomain: `${suffix}-not-approved.example.test`,
        summaryKo: `Directory ${suffix}`,
        verificationStatus: "verified_official",
        nextReviewAt: tomorrow,
        isActive: true,
        publicApproved: false,
      },
      {
        sourceSystem: "member-service-regression",
        sourceRecordKey: `${suffix}-wrong-status`,
        organizationType: "company",
        baseCountry: "KR",
        primaryDomain: `${suffix}-wrong-status.example.test`,
        summaryKo: `Directory ${suffix}`,
        verificationStatus: "needs_review",
        nextReviewAt: tomorrow,
        isActive: true,
        publicApproved: true,
      },
      {
        sourceSystem: "member-service-regression",
        sourceRecordKey: `${suffix}-expired`,
        organizationType: "company",
        baseCountry: "KR",
        primaryDomain: `${suffix}-expired.example.test`,
        summaryKo: `Directory ${suffix}`,
        verificationStatus: "verified_official",
        lastVerifiedAt: yesterday,
        nextReviewAt: yesterday,
        isActive: true,
        publicApproved: true,
      },
      {
        sourceSystem: "member-service-regression",
        sourceRecordKey: `${suffix}-inactive`,
        organizationType: "company",
        baseCountry: "KR",
        primaryDomain: `${suffix}-inactive.example.test`,
        summaryKo: `Directory ${suffix}`,
        verificationStatus: "verified_official",
        nextReviewAt: tomorrow,
        isActive: false,
        publicApproved: true,
      },
    ]).returning();
    const visibleOne = organizations[0];
    const expired = organizations[5];
    await db.insert(memberServiceOrganizationLocalizations).values([
      {
        organizationId: visibleOne.id,
        locale: "ko",
        officialName: `한국어 기관 ${suffix}`,
        displayName: `한국어 기관 ${suffix}`,
        summary: "한국어 요약",
      },
      {
        organizationId: organizations[1].id,
        locale: "ko",
        officialName: `한국어 등록기관 ${suffix}`,
        displayName: `한국어 등록기관 ${suffix}`,
      },
      {
        organizationId: organizations[1].id,
        locale: "en",
        officialName: `English Registry ${suffix}`,
        displayName: `English Registry ${suffix}`,
      },
      {
        organizationId: organizations[2].id,
        locale: "ko",
        officialName: `한국어 세번째 기관 ${suffix}`,
        displayName: `한국어 세번째 기관 ${suffix}`,
      },
    ]);

    const app = express();
    app.use(express.json());
    const { registerRoutes } = await import("./routes");
    const server = await registerRoutes(app);
    const [adminUser] = await db.insert(users).values({
      email: `directory-admin-${suffix}@example.test`,
      name: "Directory Admin",
      role: "admin",
      userType: "admin",
    }).returning();
    const [operatorUser] = await db.insert(users).values({
      email: `directory-operator-${suffix}@example.test`,
      name: "Directory Operator",
      role: "operator",
      userType: "operator",
    }).returning();
    adminUserId = adminUser.id;
    operatorUserId = operatorUser.id;
    let workbookPath: string | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, resolve);
      });
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const baseUrl = `http://127.0.0.1:${address.port}`;
      const request = async (path: string, token?: string) => {
        const response = await fetch(`${baseUrl}${path}`, {
          headers: token ? { Cookie: `auth_session=${token}` } : undefined,
        });
        const text = await response.text();
        let body: unknown = text;
        try {
          body = JSON.parse(text);
        } catch {
          // Authentication middleware may return a plain-text 401 response.
        }
        return { status: response.status, body };
      };
      const query = encodeURIComponent(suffix);
      const adminToken = issueAuthToken(adminUser, process.env.SESSION_SECRET!);
      const operatorToken = issueAuthToken(operatorUser, process.env.SESSION_SECRET!);

      const bootstrap = await request("/api/member-service/v1/bootstrap?lang=en");
      assert.equal(bootstrap.status, 200);
      assert.deepEqual(bootstrap.body.flags, getMemberServiceFlags());
      assert.equal(bootstrap.body.locale, "en");

      const pageOne = await request(`/api/member-service/v1/directory?q=${query}&language=en&page=1&limit=1`);
      assert.equal(pageOne.status, 200);
      assert.equal(pageOne.body.total, 3);
      assert.equal(pageOne.body.limit, 1);
      assert.equal(pageOne.body.page, 1);
      assert.equal(pageOne.body.totalPages, 3);
      assert.equal(pageOne.body.organizations[0].name.includes(suffix), true);
      assert.equal("sourceUrl" in pageOne.body.organizations[0], false);
      assert.equal("reviewNote" in pageOne.body.organizations[0], false);
      assert.equal("sourceRecordKey" in pageOne.body.organizations[0], false);
      assert.equal(JSON.stringify(pageOne.body).includes(`private-review-note-${suffix}`), false);
      assert.equal(JSON.stringify(pageOne.body).includes("private-source.example.test"), false);

      const pageTwo = await request(`/api/member-service/v1/directory?q=${query}&page=2&limit=1`);
      assert.equal(pageTwo.status, 200);
      assert.equal(pageTwo.body.organizations.length, 1);
      const publicDetail = await request(
        `/api/member-service/v1/directory/${visibleOne.id}?lang=en`,
      );
      assert.equal(publicDetail.status, 404);

      assert.equal(
        (await request(`/api/member-service/v1/directory/${expired.id}`)).status,
        404,
      );
      const { listMemberServiceReviewQueue } = await import("./memberServiceDirectory");
      const reviewQueue = await listMemberServiceReviewQueue({ page: 1, limit: 50 });
      const expiredReview = reviewQueue.organizations.find(
        (organization) => organization.id === expired.id,
      );
      assert.ok(expiredReview);
      assert.equal(expiredReview?.reviewReason, "verification_expired");
      const dueSoonReview = reviewQueue.organizations.find(
        (organization) => organization.id === visibleOne.id,
      );
      assert.ok(dueSoonReview);
      assert.equal(dueSoonReview?.reviewReason, "verification_due_soon");
      assert.equal(
        (await request(`/api/member-service/v1/directory/${randomUUID()}`)).status,
        404,
      );
      assert.equal(
        (await request("/api/member-service/v1/directory/not-a-uuid")).status,
        404,
      );
      assert.equal(
        (await request(`/api/member-service/v1/directory?q=${query}&limit=51`)).status,
        400,
      );
      assert.equal(
        (await request(`/api/member-service/v1/directory?q=${query}&page=0`)).status,
        400,
      );
      const adminPage = await request(
        `/api/member-service/v1/admin/directory?q=${query}&page=1&limit=50`,
        adminToken,
      );
      assert.equal(adminPage.status, 200);
      assert.equal(adminPage.body.total, 7);
      assert.equal(adminPage.body.organizations.length, 7);
      assert.equal(
        adminPage.body.organizations.some(
          (organization: { id: string }) => organization.id === organizations[3].id,
        ),
        true,
      );
      assert.equal(
        adminPage.body.organizations.some(
          (organization: { sourceUrl?: string }) =>
            organization.sourceUrl === `https://private-source.example.test/${suffix}`,
        ),
        true,
      );
      const adminPageTwo = await request(
        `/api/member-service/v1/admin/directory?q=${query}&page=2&limit=1`,
        adminToken,
      );
      assert.equal(adminPageTwo.status, 200);
      assert.equal(adminPageTwo.body.page, 2);
      assert.equal(adminPageTwo.body.limit, 1);
      assert.equal(adminPageTwo.body.totalPages, 7);
      assert.equal(
        (await request(`/api/member-service/v1/admin/directory?q=${query}`, operatorToken)).status,
        403,
      );
      assert.equal(
        (await request(`/api/member-service/v1/admin/directory?q=${query}`)).status,
        401,
      );
      const adminDetail = await request(
        `/api/member-service/v1/admin/directory/${visibleOne.id}`,
        adminToken,
      );
      assert.equal(adminDetail.status, 200);
      assert.equal(adminDetail.body.sourceRecordKey, visibleOne.sourceRecordKey);
      assert.equal(adminDetail.body.reviewNote, `private-review-note-${suffix}`);
      assert.equal(adminDetail.body.localizations.length, 1);
      assert.equal(
        (await request("/api/member-service/v1/admin/directory/not-a-uuid", adminToken)).status,
        400,
      );
      assert.equal(
        (await request(`/api/member-service/v1/admin/directory?q=${query}&limit=51`, adminToken)).status,
        400,
      );

      const workbookRows = [{
        organization_id: `${suffix}-import-one`,
        name_ko: `가져온 기관 ${suffix}`,
        organization_type: "company",
        base_country: "KR",
        summary_ko: "staged only",
        verification_status: "verified_official",
        last_verified_at: "2026-09-17T00:00:00.000Z",
        is_active: "true",
        website_url: "https://staged.example.test",
        source_url: `https://raw-source.example.test/${suffix}`,
        review_note: `raw-review-${suffix}`,
      }];
      workbookPath = createMemberServiceWorkbook(workbookRows);
      importedSourceRecordKey = workbookRows[0].organization_id;
      const { importMemberServiceWorkbook } = await import("../scripts/import-member-service-xlsx");
      const firstImport = await importMemberServiceWorkbook(workbookPath);
      importedBatchId = firstImport.batchId;
      const secondImport = await importMemberServiceWorkbook(workbookPath);
      assert.equal(firstImport.status, "staged");
      assert.equal(secondImport.status, "already_staged");
      assert.equal(secondImport.batchId, firstImport.batchId);
      const stagedRows = await db
        .select()
        .from(memberServiceImportRows)
        .where(eq(memberServiceImportRows.batchId, firstImport.batchId));
      assert.equal(stagedRows.length, 1);
      assert.equal(stagedRows[0].status, "needs_review");
      assert.equal((stagedRows[0].rawData as Record<string, unknown>).source_url, workbookRows[0].source_url);
      const stagedOrganizations = await db
        .select()
        .from(memberServiceOrganizations)
        .where(eq(memberServiceOrganizations.sourceRecordKey, workbookRows[0].organization_id));
      assert.equal(stagedOrganizations.length, 1);
      assert.equal(stagedOrganizations[0].publicApproved, false);
      const importedAdminDetail = await request(
        `/api/member-service/v1/admin/directory/${stagedOrganizations[0].id}`,
        adminToken,
      );
      assert.equal(importedAdminDetail.status, 200);
      assert.equal(importedAdminDetail.body.latestImport.status, "needs_review");
      assert.equal(
        importedAdminDetail.body.latestImport.rawData.source_url,
        workbookRows[0].source_url,
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()),
      );
      await db.delete(memberServiceOrganizations).where(inArray(
        memberServiceOrganizations.id,
        organizations.map(({ id }) => id),
      ));
      if (importedBatchId) {
        await db.delete(memberServiceImportBatches).where(eq(
          memberServiceImportBatches.id,
          importedBatchId,
        ));
      }
      if (importedSourceRecordKey) {
        await db.delete(memberServiceOrganizations).where(and(
          eq(memberServiceOrganizations.sourceSystem, "kscc_initial_seed"),
          eq(memberServiceOrganizations.sourceRecordKey, importedSourceRecordKey),
        ));
      }
      if (adminUserId) {
        await db.delete(users).where(eq(users.id, adminUserId));
      }
      if (operatorUserId) {
        await db.delete(users).where(eq(users.id, operatorUserId));
      }
      if (workbookPath) {
        rmSync(workbookPath, { force: true });
      }
    }
  },
);
