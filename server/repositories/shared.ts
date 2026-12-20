import { 
  type User, type InsertUser, type Member, type InsertMember,
  type EventRegistration, type InsertEventRegistration,
  type Inquiry, type InsertInquiry, type InquiryReply, type InsertInquiryReply,
  type InquiryWithReplies,
  type ConsentEvidence,
  type ConsentEvidenceAccessLogEntry,
  type Partner, type InsertPartner, type UserRegistrationWithEvent,
  type Post, type InsertPost, type PostTranslation, type InsertPostTranslation,
  type PostTranslationHistory,
  type PostMeta, type PostWithTranslations,
  type OrganizationMember, type InsertOrganizationMember,
   type SurveySettings, type SurveySettingsInput, type SurveySettingsHistory,
} from "@shared/schema";
import { } from "../db";
import {
  type PostAccessContext,
} from "../postAccess";
import { } from "../permissions";
import type { ConsentPurpose } from "@shared/policies";
import { } from "@shared/memberCodeOfConduct";
import { } from "../memberCodeOfConduct";
import { } from "../privacyPolicy";
import { } from "@shared/privacyPolicy";
import { parseEventDateTime } from "@shared/eventDateTime";
import {
  validatePostSchedule,
} from "../postScheduling";
import {
  validatePostMetaValue,
} from "@shared/postMetaKeys";
import type { AdminDashboardSnapshot } from "@shared/adminDashboard";
export const DEFAULT_PAGE_SIZE = 50;
export const MAX_MEMBER_PAGE_SIZE = 50;
export const MAX_POST_PAGE_SIZE = 100;
export const MAX_ADMIN_COLLECTION_PAGE_SIZE = 50;

export type EventRegistrationErrorCode =
  | "EVENT_NOT_FOUND"
  | "NOT_AN_EVENT"
  | "EVENT_NOT_PUBLISHED"
  | "EVENT_NOT_STARTED"
  | "EVENT_EXPIRED"
  | "EVENT_CLOSED"
  | "EVENT_CAPACITY_REACHED"
  | "EVENT_CONFIGURATION_INVALID"
  | "REGISTRATION_DUPLICATE"
  | "REGISTRATION_NOT_FOUND"
  | "REGISTRATION_NOT_OWNER"
  | "REGISTRATION_ALREADY_CANCELLED"
  | "REGISTRATION_ATTENDED";

export type AccountRole = "admin" | "operator" | "user";

export type SurveySettingsHistoryEntry = SurveySettingsHistory;
export interface ConsentEvidenceInput {
  purpose: ConsentPurpose;
  policyVersion: string;
}
export type PageTranslationHistoryEntry = PostTranslationHistory & {
  postSlug: string;
};
export class DuplicateInquiryError extends Error {
  constructor() {
    super("A matching inquiry was submitted recently");
    this.name = "DuplicateInquiryError";
  }
}

export type UserDeletionErrorCode = "LAST_ACTIVE_ADMIN" | "HAS_INQUIRY_HISTORY";

export class UserDeletionError extends Error {
  constructor(
    public readonly code: UserDeletionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "UserDeletionError";
  }
}

export type AccountClosureErrorCode = "INVALID_REAUTH" | "LAST_ACTIVE_ADMIN";

export class AccountClosureError extends Error {
  constructor(
    public readonly code: AccountClosureErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AccountClosureError";
  }
}

export interface PersonalDataExport {
  exportVersion: 1;
  exportedAt: string;
  account: {
    name: string;
    email: string | null;
    weixin: string | null;
    userType: string;
    membershipTier: string;
    createdAt: string;
  };
  member: {
    companyName: string;
    companyNameEn: string | null;
    companyNameZh: string | null;
    industry: string;
    country: string;
    city: string;
    address: string;
    contactPerson: string;
    contactEmail: string;
    contactPhone: string | null;
    membershipLevel: string;
    membershipStatus: string;
    createdAt: string;
    updatedAt: string;
  } | null;
  registrations: Array<{
    registrationId: string;
    status: string;
    paymentStatus: string | null;
    createdAt: string;
    event: {
      slug: string;
      title: string | null;
      eventDate: string | null;
      location: string | null;
    } | null;
  }>;
}

export function getPostMetaValueColumns(value: any): Pick<
  PostMeta,
  "value" | "valueText" | "valueNumber" | "valueBoolean" | "valueTimestamp"
> {
  const isDate = value instanceof Date;
  return {
    value: value !== null && typeof value === "object" && !isDate ? value : null,
    valueText: typeof value === "string" ? value : null,
    valueNumber: typeof value === "number" ? value : null,
    valueBoolean: typeof value === "boolean" ? value : null,
    valueTimestamp: isDate ? value : null,
  };
}

export function getStoredPostMetaValue(meta: PostMeta): unknown {
  const values = [
    meta.value,
    meta.valueText,
    meta.valueNumber,
    meta.valueBoolean,
    meta.valueTimestamp,
  ].filter((value) => value !== null && value !== undefined);
  return values.length === 1 ? values[0] : undefined;
}
export function boundedPageSize(limit: number | undefined, max: number): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return Math.min(DEFAULT_PAGE_SIZE, max);
  }

  return Math.min(Math.max(Math.trunc(limit), 1), max);
}

export function boundedOffset(offset: number | undefined): number {
  if (offset === undefined || !Number.isFinite(offset)) {
    return 0;
  }

  return Math.max(Math.trunc(offset), 0);
}

export function getEventMetaValue(meta: PostMeta[], keys: string[]): unknown {
  const item = meta.find(({ key }) => keys.includes(key));
  if (!item) return undefined;
  if (item.valueText !== null) return item.valueText;
  if (item.valueNumber !== null) return item.valueNumber;
  if (item.valueBoolean !== null) return item.valueBoolean;
  if (item.valueTimestamp !== null) return item.valueTimestamp;
  return item.value ?? undefined;
}

export function preparePostUpdate(currentPost: Post, updates: Partial<Post>): Partial<Post> {
  const updateData = { ...updates };
  const hasExplicitSchedule = Object.prototype.hasOwnProperty.call(updates, "scheduledAt");
  const statusChanged = updates.status !== undefined && updates.status !== currentPost.status;

  // An explicit manual publish, unpublish, or archive supersedes a prior
  // schedule. A caller can intentionally replace it in the same update by
  // supplying scheduledAt together with status=draft.
  if (!hasExplicitSchedule &&
    (updates.status === "published" || statusChanged)) {
    updateData.scheduledAt = null;
  }

  return updateData;
}
export interface IStorage {
  // Users
  getUser(id: string): Promise<User | undefined>;

  getUserByEmail(email: string): Promise<User | undefined>;

  getConsentEvidence(
    subject: { userId?: string; inquiryId?: string },

  ): Promise<Array<Pick<ConsentEvidence, "id" | "purpose" | "policyVersion" | "consentedAt">>>;

  recordConsentEvidenceAccess(
    adminUserId: string,
    subjectType: "account" | "inquiry",
    subjectId: string,
    action: "view" | "export",

  ): Promise<void>;

  getConsentEvidenceAccessLog(filters?: {
    subjectType?: "account" | "inquiry";
    subjectId?: string;
    action?: "view" | "export";
    limit?: number;
    offset?: number;

  }): Promise<{ entries: ConsentEvidenceAccessLogEntry[]; total: number }>;

  cleanupConsentEvidenceAccessLog(options: {
    cutoff: Date;
    now: Date;
    limit?: number;
  }): Promise<{ deleted: number; held: number }>;

  setConsentEvidenceAccessLogRetentionHold(
    id: string,
    holdUntil: Date | null,
  ): Promise<boolean>;

  getUserCount(): Promise<number>;

  getAdminDashboardSnapshot(
    access: PostAccessContext,
    now?: Date,

  ): Promise<AdminDashboardSnapshot>;

  getUsers(filters?: {
    limit?: number;
    offset?: number;
    search?: string;
    role?: AccountRole;
    isActive?: boolean;

  }): Promise<{ users: User[]; total: number }>;

  createUser(user: InsertUser & { role?: string; userType?: string }): Promise<User>;

  createUserWithMember(userData: InsertUser & { role?: string; userType?: string }, memberData: Omit<InsertMember, 'userId'>): Promise<{ user: User; member: Member }>;

  createUserForRegistration(
    userData: InsertUser & { userType?: string },
    consents?: readonly ConsentEvidenceInput[],

  ): Promise<User>;

  createUserWithMemberForRegistration(
    userData: InsertUser & { userType?: string },
    memberData: Omit<InsertMember, 'userId'>,
    consents?: readonly ConsentEvidenceInput[],

  ): Promise<{ user: User; member: Member }>;

  updateUser(id: string, updates: Partial<User>): Promise<User | undefined>;

  resetUserPassword(id: string, password: string): Promise<User | undefined>;

  updateUserAuthorization(
    id: string,
    updates: Partial<User>,
    accountRole?: AccountRole,

  ): Promise<User | undefined>;

  revokeUserSessions(id: string): Promise<boolean>;

  deleteUserAccount(id: string): Promise<boolean>;

  getPersonalDataExport(id: string): Promise<PersonalDataExport | undefined>;

  closeUserAccount(id: string, currentPassword: string): Promise<boolean>;

  updateUserMembership(id: string, tierId: string, roleId: string): Promise<User | undefined>;

  bootstrapAdmin(email: string, password?: string): Promise<User>;

  validateUser(email: string, password: string): Promise<User | undefined>;

  // Members

  getMember(id: string): Promise<Member | undefined>;

  getMemberByUserId(userId: string): Promise<Member | undefined>;

  getMembers(filters?: {
    country?: string;
    industry?: string;
    membershipLevel?: string;
    membershipStatus?: string;
    search?: string;
    admin?: boolean;
    limit?: number;
    offset?: number;

  }): Promise<{ members: Member[]; total: number }>;

  createMember(member: InsertMember): Promise<Member>;

  updateMember(id: string, updates: Partial<Member>): Promise<Member | undefined>;

  // Event Registrations

  getEventRegistration(eventId: string, userId: string): Promise<EventRegistration | undefined>;

  getEventRegistrationById(id: string): Promise<EventRegistration | undefined>;

  getEventRegistrations(eventId: string): Promise<EventRegistration[]>;

  getUserRegistrations(userId: string): Promise<UserRegistrationWithEvent[]>;

  createEventRegistration(registration: InsertEventRegistration): Promise<EventRegistration | undefined>;

  registerForEvent(registration: InsertEventRegistration): Promise<EventRegistration>;

  cancelEventRegistration(id: string, userId: string): Promise<EventRegistration>;

  updateEventRegistration(id: string, updates: Partial<EventRegistration>): Promise<EventRegistration | undefined>;

  // Inquiries

  getInquiry(id: string): Promise<Inquiry | undefined>;

  getInquiryWithReplies(id: string): Promise<InquiryWithReplies | undefined>;

  getInquiries(filters?: {
    status?: string;
    category?: string;
    search?: string;
    limit?: number;
    offset?: number;

  }): Promise<{ inquiries: Inquiry[]; total: number }>;

  createInquiry(inquiry: InsertInquiry, consent?: ConsentEvidenceInput): Promise<Inquiry>;

  updateInquiry(id: string, updates: Partial<Inquiry>): Promise<Inquiry | undefined>;
  
  // Inquiry Replies

  getInquiryReplies(inquiryId: string): Promise<InquiryReply[]>;

  createInquiryReply(reply: InsertInquiryReply): Promise<InquiryReply>;

  updateInquiryReplyEmailStatus(id: string, sent: boolean): Promise<void>;

  // Partners

  getPartner(id: string): Promise<Partner | undefined>;

  getPartners(filters?: {
    active?: boolean;
    search?: string;
    category?: string;
    limit?: number;
    offset?: number;

  }): Promise<{ partners: Partner[]; total: number }>;

  createPartner(partner: InsertPartner): Promise<Partner>;

  updatePartner(id: string, updates: Partial<Partner>): Promise<Partner | undefined>;

  deletePartner(id: string): Promise<void>;

  // Survey settings

  getSurveySettings(): Promise<SurveySettings | undefined>;

  getSurveySettingsById(id: string): Promise<SurveySettings | undefined>;

  getSurveySettingsList(filters?: {
    limit?: number;
    offset?: number;
    search?: string;
    status?: "inactive" | "upcoming" | "active" | "ended";

  }): Promise<{ surveys: SurveySettings[]; total: number }>;

  getActiveSurveySettings(now?: Date, limit?: number): Promise<SurveySettings[]>;

  createSurveySettings(settings: SurveySettingsInput, updatedBy: string): Promise<SurveySettings>;

  updateSurveySettings(id: string, settings: SurveySettingsInput, updatedBy: string): Promise<SurveySettings | undefined>;

  deactivateSurveySettings(id: string, updatedBy: string): Promise<SurveySettings | undefined>;

  upsertSurveySettings(settings: SurveySettingsInput, updatedBy: string): Promise<SurveySettings>;

  getSurveySettingsHistory(filters?: {
    surveySettingsId?: string;
    limit?: number;
    offset?: number;
    snapshotVersion?: number;

  }): Promise<{ history: SurveySettingsHistoryEntry[]; total: number; snapshotVersion: number }>;

  // Post Meta

  getPostAccessContext(userId?: string, managementRequested?: boolean): Promise<PostAccessContext>;
  // Posts

  getPost(id: string): Promise<Post | undefined>;

  getPostBySlug(slug: string): Promise<Post | undefined>;

  getPostByObjectPath(objectPath: string): Promise<Post | undefined>;

  claimDueScheduledPosts(now: Date, limit: number): Promise<Post[]>;

  getResourcePostsNeedingAcl(now: Date, limit: number): Promise<Post[]>;

  getPostBySlugWithTranslations(slug: string, locale?: string, access?: PostAccessContext): Promise<PostWithTranslations | undefined>;

  getPostWithTranslations(id: string, locale?: string, access?: PostAccessContext): Promise<PostWithTranslations | undefined>;

  getPosts(filters?: {
    postType?: string;
    status?: string;
    visibility?: string;
    authorId?: string;
    isFeatured?: boolean;
    tags?: string[];
    resourceType?: string;
    region?: string;
    industry?: string;
    search?: string;
    category?: string;
    publishedAfter?: Date;
    publishedBefore?: Date;
    upcoming?: boolean;
    includeUndated?: boolean;
    locale?: string;
    compact?: boolean;
    limit?: number;
    offset?: number;
    access?: PostAccessContext;

  }): Promise<{ posts: PostWithTranslations[]; total: number }>;

  getResourceCategoryCounts(access?: PostAccessContext): Promise<Record<string, number>>;
  getPublicResourceFilterOptions(): Promise<{ regions: string[]; industries: string[]; types: string[] }>;

  createPost(post: InsertPost): Promise<Post>;

  updatePost(
    id: string,
    updates: Partial<Omit<Post, "authorId">> & { authorId?: never },

  ): Promise<Post | undefined>;

  updatePostComplete(
    id: string,
    updates: Partial<Omit<Post, "authorId">> & { authorId?: never },
    translation: InsertPostTranslation,
    metadata: Array<{ key: string; value?: any }>,
    changedBy?: string,
  ): Promise<Post | undefined>;
  deletePost(id: string): Promise<void>;

  // Post Translations

  getPostTranslation(postId: string, locale: string): Promise<PostTranslation | undefined>;

  getPostTranslations(postId: string): Promise<PostTranslation[]>;

  createPostTranslation(translation: InsertPostTranslation): Promise<PostTranslation>;

  updatePostTranslation(id: string, updates: Partial<PostTranslation>): Promise<PostTranslation | undefined>;

  upsertPostTranslation(translation: InsertPostTranslation, changedBy?: string): Promise<PostTranslation>;

  getPageTranslationHistory(filters?: {
    postId?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ history: PageTranslationHistoryEntry[]; total: number }>;

  getPostMeta(postId: string, key: string, access?: PostAccessContext): Promise<PostMeta | undefined>;

  getPostMetaAll(postId: string, access?: PostAccessContext): Promise<PostMeta[]>;

  setPostMeta(postId: string, key: string, value: any): Promise<PostMeta>;

  deletePostMeta(postId: string, key: string): Promise<void>;

  incrementPostMetaNumber(postId: string, key: string, amount?: number): Promise<number>;

  markResourceAclSynchronized(postId: string, marker: string): Promise<void>;

  // Organization Members

  getOrganizationMember(id: string): Promise<OrganizationMember | undefined>;

  getOrganizationMembers(filters?: {
    category?: string;
    categories?: readonly string[];
    search?: string;
    isActive?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<{ members: OrganizationMember[]; total: number }>;

  createOrganizationMember(member: InsertOrganizationMember): Promise<OrganizationMember>;

  updateOrganizationMember(id: string, updates: Partial<OrganizationMember>): Promise<OrganizationMember | undefined>;

  reorderOrganizationMembers(category: string, memberIds: string[]): Promise<OrganizationMember[]>;

  deleteOrganizationMember(id: string): Promise<void>;

  resolveWechatUser(identity: {
    appId: string;
    openId: string;
    unionId?: string;

  }): Promise<User>;

  createAuthHandoffCode(userId: string, code: string, expiresAt: Date): Promise<void>;

  consumeAuthHandoffCode(code: string): Promise<User | undefined>;
}


export type AclRoleCode = "admin" | "operator" | "editor" | "member" | "guest";

export const ACCOUNT_ROLE_TO_ACL_ROLE: Record<AccountRole, AclRoleCode> = {
  admin: "admin",
  operator: "operator",
  user: "member",
};

export class AuthorizationStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthorizationStateError";
  }
}

export const ACL_ROLE_TO_ACCOUNT_ROLE: Record<AclRoleCode, AccountRole> = {
  admin: "admin",
  operator: "operator",
  editor: "user",
  member: "user",
  guest: "user",
};

export function validateEventCapacity(meta: PostMeta[], activeRegistrationCount: number): void {
  const capacityValue = getEventMetaValue(meta, ["event.capacity"]);
  const capacity = parseEventCapacity(capacityValue);
  if (capacityValue !== undefined && capacity === undefined) {
    throw new EventRegistrationError(
      "EVENT_CONFIGURATION_INVALID",
      "Event capacity is not configured correctly",
    );
  }
  if (capacity !== undefined && activeRegistrationCount >= capacity) {
    throw new EventRegistrationError("EVENT_CAPACITY_REACHED", "Event is at capacity");
  }
}

export function isEventClosed(meta: PostMeta[]): boolean {
  const closedValue = getEventMetaValue(meta, [
    "event.registrationClosed",
    "event.closed",
    "registrationClosed",
    "closed",
  ]);
  if (closedValue === true) return true;
  if (typeof closedValue === "string") {
    return ["true", "1", "yes", "closed"].includes(closedValue.trim().toLowerCase());
  }

  const registrationStatus = getEventMetaValue(meta, [
    "event.registrationStatus",
    "registrationStatus",
  ]);
  return typeof registrationStatus === "string" &&
    registrationStatus.trim().toLowerCase() === "closed";
}

export function parseEventDate(value: unknown): Date | undefined {
  return parseEventDateTime(value) ?? undefined;
}

export function parseEventCapacity(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return undefined;
  return parsed;
}

export class EventRegistrationError extends Error {
  constructor(
    public readonly code: EventRegistrationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "EventRegistrationError";
  }
}

export function validateEventRegistrationAvailability(
  event: Post,
  meta: PostMeta[],
  now: Date,
): void {
  if (event.postType !== "event") {
    throw new EventRegistrationError("NOT_AN_EVENT", "Post is not an event");
  }
  if (event.status !== "published") {
    throw new EventRegistrationError("EVENT_NOT_PUBLISHED", "Event is not published");
  }
  if (event.publishedAt && event.publishedAt > now) {
    throw new EventRegistrationError("EVENT_NOT_PUBLISHED", "Event is not published yet");
  }
  if (event.expiresAt && event.expiresAt <= now) {
    throw new EventRegistrationError("EVENT_EXPIRED", "Event has expired");
  }
  if (isEventClosed(meta)) {
    throw new EventRegistrationError("EVENT_CLOSED", "Event registration is closed");
  }

  const eventDate = parseEventDate(getEventMetaValue(meta, ["event.eventDate", "event.date"]));
  if (!eventDate) {
    throw new EventRegistrationError(
      "EVENT_CONFIGURATION_INVALID",
      "Event date is not configured",
    );
  }
  if (eventDate <= now) {
    throw new EventRegistrationError("EVENT_NOT_STARTED", "Event has already started");
  }

  const endDate = parseEventDate(getEventMetaValue(meta, ["event.endDate"]));
  if (endDate && endDate <= now) {
    throw new EventRegistrationError("EVENT_EXPIRED", "Event has ended");
  }

  const registrationDeadline = parseEventDate(
    getEventMetaValue(meta, ["event.registrationDeadline"]),
  );
  if (registrationDeadline && registrationDeadline <= now) {
    throw new EventRegistrationError("EVENT_CLOSED", "Event registration is closed");
  }
}

export function isValidStoredPostMeta(postType: string, meta: PostMeta): boolean {
  const value = getStoredPostMetaValue(meta);
  if (value === undefined) return false;
  try {
    validatePostMetaValue(postType, meta.key, value);
    return true;
  } catch {
    return false;
  }
}

export function validatePostWrite(
  post: Partial<Pick<Post, "publishedAt" | "scheduledAt" | "expiresAt">> & {
    status?: Post["status"];
  },
): void {
  validatePostSchedule({
    ...post,
    status: post.status || "draft",
    publishedAt: post.publishedAt ?? null,
    scheduledAt: post.scheduledAt ?? null,
    expiresAt: post.expiresAt ?? null,
  });
}

