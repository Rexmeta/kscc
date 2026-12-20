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

