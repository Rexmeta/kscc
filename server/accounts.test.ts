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

