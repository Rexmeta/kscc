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

