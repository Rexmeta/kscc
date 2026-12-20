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

