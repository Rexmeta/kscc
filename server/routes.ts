import type { Express, Request, Response, NextFunction } from "express";
import { createServer, type Server } from "http";
import { randomBytes } from "node:crypto";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { canReadPost, publicPostAccess } from "./postAccess";
import {
  insertUserSchema,
  insertMemberSchema,
  insertEventRegistrationSchema,
  insertInquirySchema,
  insertInquiryReplySchema,
  insertPartnerSchema,
  partnerUrlSchema,
  updatePartnerSchema,
  insertOrganizationMemberSchema,
  inquiryCategorySchema,
  inquiryStatusSchema,
  memberProfileSchema,
  memberAdminSchema,
  surveySettingsSchema,
  users,
  type User,
} from "@shared/schema";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { sql, eq } from "drizzle-orm";
import "./types";
import {
  InvalidObjectPathError,
  ObjectOwnershipError,
  ObjectStorageService,
  ObjectNotFoundError,
  canMutateObjectAcl,
  objectStorageClient,
} from "./objectStorage";
import {
  getUserMembershipInfo,
  getUserMembershipInfoBatch,
  getUserPermissions,
  hasPermission,
  hasAnyPermission,
  requirePermission,
  requireAnyPermission,
} from "./permissions";
import {
  AccountClosureError,
  AuthorizationStateError,
  DuplicateInquiryError,
  EventRegistrationError,
  UserDeletionError,
  storage,
  type AccountRole,
} from "./storage";
import { db } from "./db";
import postsRouter from "./routes/posts";
import { emailService } from "./email";
import {
  isExecutiveManagementCategory,
  ORGANIZATION_CATEGORY_ORDER,
  organizationCategorySchema,
} from "@shared/organization";
import { getPostPermissionKey } from "./postPermissions";
import { isSurveyVisible } from "@shared/survey";
import {
  inquiryConsentSchema,
  registrationConsentSchema,
} from "@shared/policies";
import {
  getCurrentMemberCodeOfConduct,
  getMemberCodeOfConductVersion,
  ensureMemberCodeOfConductPage,
  listMemberCodeOfConductVersions,
  publishMemberCodeOfConduct,
  StaleMemberCodeOfConductConsentError,
} from "./memberCodeOfConduct";
import {
  ensurePrivacyPolicyPage,
  getCurrentPrivacyPolicy,
  getPrivacyPolicyVersion,
  InvalidPrivacyPolicyPublicationError,
  listPrivacyPolicyVersions,
  publishPrivacyPolicy,
  StalePrivacyPolicyConsentError,
} from "./privacyPolicy";
import {
  clearAuthSessionCookie,
  ensureCsrfCookie,
  getCsrfToken,
  getSessionToken,
  getTokenSessionVersion,
  hashPassword,
  isUniqueViolation,
  issueAuthToken,
  setAuthSessionCookie,
  normalizedEmailSchema,
  passwordSchema,
  toSafeUser,
  verifyAuthToken,
} from "./auth";
import { emitOperationalEvent, getCorrelationId } from "./telemetry";
import { toAdminMember, toOwnMember } from "./dtos";
import {
  clearStateCookieHeader,
  createSignedState,
  exchangeWechatCode,
  getClientCallbackLocation,
  getCookieValue,
  getWechatAuthorizeUrl,
  getWechatConfig,
  stateCookieHeader,
  verifySignedState,
  WECHAT_HANDOFF_TTL_MS,
  WECHAT_STATE_COOKIE,
} from "./wechatOAuth";
import { getMemberServiceFlags, isMemberServiceDirectoryEnabled } from "./memberServiceFlags";
import {
  getMemberServiceOrganizationReview,
  getAdminOrganization,
  listAdminOrganizations,
  listMemberServiceReviewAuditHistory,
  listMemberServiceReviewQueue,
  listPublicOrganizations,
  MemberServiceVisibilityError,
  reviewMemberServiceOrganization,
  setMemberServiceOrganizationVisibility,
} from "./memberServiceDirectory";
import {
  CONNECTION_OPERATOR_MANAGE_PERMISSION,
  CONNECTION_OPERATOR_READ_PERMISSION,
  ConnectionConflictError,
  ConnectionNotFoundError,
  canReadConnection,
  createConnectionDraft,
  createConnectionMessage,
  getConnectionRequest,
  listConnectionRequests,
  recordConnectionView,
  submitConnectionRequest,
  toConnectionDto,
  toConnectionSummary,
  transitionConnectionRequest,
  updateConnectionDraft,
  type ConnectionStatus,
} from "./memberServiceConnections";
const JWT_SECRET = process.env.SESSION_SECRET;
if (!JWT_SECRET) {
  throw new Error('SECURITY ERROR: SESSION_SECRET environment variable must be set');
}

const memberQuerySchema = z.object({
  country: z.string().trim().max(100).optional(),
  industry: z.string().trim().max(100).optional(),
  membershipLevel: z.string().trim().max(50).optional(),
  membershipStatus: z.enum(["pending", "active", "inactive"]).optional(),
  search: z.string().trim().max(100).optional(),
  admin: z.enum(["true", "false"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
});

const inquiryQuerySchema = z.object({
  status: inquiryStatusSchema.optional(),
  category: inquiryCategorySchema.optional(),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();

const memberServiceReviewQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(25),
}).strict();

const memberServiceAdminDirectoryQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  service: z.string().trim().max(80).optional(),
  region: z.string().trim().max(80).optional(),
  organizationType: z.string().trim().max(80).optional(),
  language: z.enum(["ko", "en", "zh"]).default("ko"),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
}).strict();

const memberServiceReviewBodySchema = z.object({
  decision: z.enum(["approve", "limit", "reject"]),
  evidenceUrl: z.string()
    .trim()
    .url()
    .max(2048)
    .refine((value) => value.startsWith("https://") || value.startsWith("http://"), {
      message: "Evidence URL must use http or https.",
    })
    .optional(),
  verificationDate: z.coerce.date().optional(),
  note: z.string().trim().max(2000).optional(),
}).strict();

const memberServiceVisibilityBodySchema = z.object({
  visible: z.boolean(),
}).strict();

const paginatedCollectionQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(50),
}).strict();

const surveyQuerySchema = paginatedCollectionQuerySchema.extend({
  search: z.string().trim().max(100).optional(),
  status: z.enum(["inactive", "upcoming", "active", "ended"]).optional(),
}).strict();

const userQuerySchema = paginatedCollectionQuerySchema.extend({
  search: z.string().trim().max(100).optional(),
  role: z.enum(["admin", "operator", "user"]).optional(),
  isActive: z.enum(["true", "false"]).optional(),
}).strict();

const passwordResetSchema = z.object({
  password: passwordSchema,
}).strict();

const partnerQuerySchema = paginatedCollectionQuerySchema.extend({
  admin: z.enum(["true", "false"]).optional(),
  search: z.string().trim().max(100).optional(),
  category: z.enum(["sponsor", "partner", "government"]).optional(),
  isActive: z.enum(["true", "false"]).optional(),
}).strict();

const inquiryIdSchema = z.string().uuid();

const consentEvidenceSubjectQuerySchema = z.object({
  userId: z.string().uuid().optional(),
  inquiryId: z.string().uuid().optional(),
}).strict().refine(
  (data) => Boolean(data.userId) !== Boolean(data.inquiryId),
  { message: "Exactly one of userId or inquiryId is required" },
);
const consentEvidenceAccessLogQuerySchema = paginatedCollectionQuerySchema.extend({
  subjectType: z.enum(["account", "inquiry"]).optional(),
  subjectId: z.string().uuid().optional(),
  action: z.enum(["view", "export"]).optional(),
}).strict();
const consentEvidenceAccessLogRetentionHoldSchema = z.object({
  holdUntil: z.coerce.date().nullable(),
}).strict();
const inquiryUpdateSchema = z.object({
  status: inquiryStatusSchema.optional(),
  category: inquiryCategorySchema.optional(),
}).strict().refine(
  (data) => Object.keys(data).length > 0,
  { message: "At least one inquiry field is required" },
);
const inquiryReplyRequestSchema = z.object({
  message: z.string().trim().min(1, "Reply message is required").max(10_000),
  sendEmail: z.boolean().default(false),
}).strict();

const surveyHistoryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  surveyId: z.string().trim().min(1).max(100).optional(),
  snapshotVersion: z.coerce.number().int().min(1).optional(),
}).strict();
const surveyIdSchema = z.string().trim().min(1).max(100);
const inquiryCreateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: { message: "Too many inquiries. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});
const inquiryReplyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => req.user?.id || ipKeyGenerator(req.ip || "unknown"),
  message: { message: "Too many inquiry replies. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});

const executiveCategory = 'executives';
const executivePermissions = {
  read: 'organization.executives.read',
  create: 'organization.executives.create',
  update: 'organization.executives.update',
} as const;

const organizationMemberQuerySchema = z.object({
  category: organizationCategorySchema.optional(),
  search: z.string().trim().max(100).optional(),
  isActive: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(50),
}).strict();

const organizationMemberIdSchema = z.string().uuid();
const partnerIdSchema = z.string().uuid();
const organizationMemberReorderSchema = z.object({
  category: organizationCategorySchema,
  memberIds: z.array(z.string().uuid()).min(1).max(200),
}).strict().refine(
  (data) => new Set(data.memberIds).size === data.memberIds.length,
  { message: "Duplicate organization member ids are not allowed" },
);

function toPublicMember(member: import("@shared/schema").Member) {
  const {
    userId,
    address,
    phone,
    contactPerson,
    contactEmail,
    contactPhone,
    membershipStatus,
    ...publicMember
  } = member;
  return publicMember;
}

const CSRF_HEADER = "x-csrf-token";
const CSRF_SESSION_ESTABLISHING_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/wechat/exchange",
]);
export async function authenticateToken(req: Request, res: Response, next: NextFunction) {
  const token = getSessionToken(req);

  if (!token) {
    return res.sendStatus(401);
  }

  let tokenPayload: jwt.JwtPayload;
  try {
    tokenPayload = verifyAuthToken(token, JWT_SECRET!);
  } catch (error: any) {
    emitOperationalEvent("auth.failure", "warn", {
      correlationId: getCorrelationId(req),
      operation: "token_verify",
      reason: "invalid_token",
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
    clearAuthSessionCookie(res);
    return res.sendStatus(403);
  }

  const tokenSessionVersion = getTokenSessionVersion(tokenPayload);
  if (tokenSessionVersion === undefined) {
    clearAuthSessionCookie(res);
    return res.sendStatus(403);
  }

  try {
    // Never trust role or email claims from a long-lived token. Fetching the
    // current account on every protected request makes demotions and
    // deactivations effective immediately.
    const dbUser = await storage.getUser(tokenPayload.id);
    if (!dbUser || !dbUser.isActive || (dbUser.sessionVersion ?? 0) !== tokenSessionVersion) {
      clearAuthSessionCookie(res);
      return res.sendStatus(403);
    }

    req.user = { id: dbUser.id, email: dbUser.email, role: dbUser.role };
    next();
  } catch (error) {
    emitOperationalEvent("auth.failure", "error", {
      correlationId: getCorrelationId(req),
      operation: "account_lookup",
      reason: "authorization_unavailable",
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
    clearAuthSessionCookie(res);
    return res.sendStatus(403);
  }
}

// Public endpoints may use a valid token for member-only content, but an
// absent or invalid token should simply be treated as anonymous.
export async function optionalAuthenticateToken(req: Request, res: Response, next: NextFunction) {
  const token = getSessionToken(req);

  if (!token) return next();

  let tokenPayload: jwt.JwtPayload;
  try {
    tokenPayload = verifyAuthToken(token, JWT_SECRET!);
  } catch {
    clearAuthSessionCookie(res);
    return next();
  }

  const tokenSessionVersion = getTokenSessionVersion(tokenPayload);
  if (tokenSessionVersion === undefined) {
    clearAuthSessionCookie(res);
    return next();
  }

  try {
    // Optional authentication still needs the current account state.
    // Otherwise a demoted or deactivated account could retain access to
    // member-only content through a stale token claim.
    const dbUser = await storage.getUser(tokenPayload.id);
    if (dbUser?.isActive && (dbUser.sessionVersion ?? 0) === tokenSessionVersion) {
      req.user = { id: dbUser.id, email: dbUser.email, role: dbUser.role };
    } else {
      clearAuthSessionCookie(res);
    }
  } catch {
    // Fail closed for member content when the account cannot be loaded.
    clearAuthSessionCookie(res);
  }
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ message: 'Admin access required' });
  }
  next();
}

function requireAdminOrPermission(permission: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.user?.role === 'admin') {
      return next();
    }
    return requirePermission(permission)(req, res, next);
  };
}

export function requireAdminOrAnyPermission(...permissionKeys: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.user?.role === 'admin') {
      return next();
    }
    return requireAnyPermission(...permissionKeys)(req, res, next);
  };
}

const managedContentPermissionKeys = [
  "news.create",
  "event.create",
  "resource.upload",
  "member.update",
] as const;

function requireManagedContentUploadAccess() {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) return res.sendStatus(401);
    try {
      if (
        req.user.role === "admin" ||
        await hasAnyPermission(req.user.id, [...managedContentPermissionKeys]) ||
        await storage.getMemberByUserId(req.user.id)
      ) {
        return next();
      }
      return res.status(403).json({ message: "Managed content upload access required" });
    } catch (error) {
      return next(error);
    }
  };
}

function requireAdminOrOperatorPermission(permission: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.user?.role === 'admin') {
      return next();
    }
    if (req.user?.role !== 'operator') {
      return res.status(403).json({ message: 'Operator access required' });
    }
    const allowed = await hasPermission(req.user.id, permission);
    if (!allowed) {
      return res.status(403).json({
        message: 'Insufficient permissions',
        required: permission,
      });
    }
    next();
  };
}

function requireAdminOrOperatorAnyPermission(...permissionKeys: string[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.user?.role === 'admin') {
      return next();
    }
    if (req.user?.role !== 'operator') {
      return res.status(403).json({ message: 'Operator access required' });
    }
    const allowed = await hasAnyPermission(req.user.id, permissionKeys);
    if (!allowed) {
      return res.status(403).json({
        message: 'Insufficient permissions',
        requiredAny: permissionKeys,
      });
    }
    next();
  };
}
export async function registerRoutes(app: Express): Promise<Server> {
  app.use(ensureCsrfCookie);
  app.use(csrfProtection);

  await ensureMemberCodeOfConductPage();
  await ensurePrivacyPolicyPage();

  // Mount Posts API router
  app.use("/api/posts", postsRouter);

  app.get("/api/policies/privacy", async (_req, res) => {
    try {
      const policy = await getCurrentPrivacyPolicy();
      if (!policy) return res.status(404).json({ message: "게시된 개인정보처리방침이 없습니다." });
      res.set("Cache-Control", "no-store");
      return res.json({
        version: policy.version,
        effectiveDate: policy.effectiveDate,
        title: policy.title,
        content: policy.content,
        contentEn: policy.contentEn,
        contentZh: policy.contentZh,
        publishedAt: policy.publishedAt.toISOString(),
      });
    } catch {
      return res.status(500).json({ message: "개인정보처리방침을 불러오지 못했습니다." });
    }
  });

  app.get(
    "/api/admin/policies/privacy/versions",
    authenticateToken,
    requireAdminOrPermission("page.read"),
    async (_req, res) => {
      try {
        return res.json({ versions: await listPrivacyPolicyVersions() });
      } catch {
        return res.status(500).json({ message: "개인정보처리방침 버전 이력을 불러오지 못했습니다." });
      }
    },
  );

  app.get(
    "/api/admin/policies/privacy/versions/:version",
    authenticateToken,
    requireAdminOrAnyPermission("page.read", "consent.read"),
    async (req, res) => {
      const version = z.string().trim().min(1).max(100).safeParse(req.params.version);
      if (!version.success) {
        return res.status(400).json({ message: "올바른 개인정보처리방침 버전을 입력해주세요." });
      }
      try {
        const policy = await getPrivacyPolicyVersion(version.data);
        if (!policy) return res.status(404).json({ message: "개인정보처리방침 버전을 찾을 수 없습니다." });
        return res.json({
          version: policy.version,
          effectiveDate: policy.effectiveDate,
          title: policy.title,
          content: policy.content,
          contentEn: policy.contentEn,
          contentZh: policy.contentZh,
          publishedAt: policy.publishedAt.toISOString(),
          publishedByName: policy.publishedByName || "알 수 없음",
        });
      } catch {
        return res.status(500).json({ message: "개인정보처리방침 버전을 불러오지 못했습니다." });
      }
    },
  );

  app.post(
    "/api/admin/policies/privacy/publish",
    authenticateToken,
    requireAdminOrPermission("page.update"),
    async (req, res) => {
      const body = z.object({
        version: z.string().trim().min(1).max(100),
        effectiveDate: z.string().trim().min(1).max(200),
        content: z.string().min(1).max(100_000).refine((value) => value.trim().length > 0),
        contentEn: z.string().max(100_000).nullable().optional(),
        contentZh: z.string().max(100_000).nullable().optional(),
      }).strict().safeParse(req.body);
      if (!body.success) {
        return res.status(400).json({ message: "문안, 시행일, 버전을 확인해주세요." });
      }
      try {
        const published = await publishPrivacyPolicy(body.data, req.user!.id);
        return res.json({
          version: published.version,
          effectiveDate: published.effectiveDate,
          publishedAt: published.publishedAt.toISOString(),
        });
      } catch (error) {
        if (error instanceof InvalidPrivacyPolicyPublicationError) {
          return res.status(400).json({ message: error.message });
        }
        if (isUniqueViolation(error)) {
          return res.status(409).json({ message: "이미 사용 중인 정책 버전입니다. 새 버전을 입력해주세요." });
        }
        return res.status(500).json({ message: "개인정보처리방침 게시에 실패했습니다." });
      }
    },
  );

  app.get("/api/policies/member-code-of-conduct", async (_req, res) => {
    try {
      const policy = await getCurrentMemberCodeOfConduct();
      if (!policy) return res.status(404).json({ message: "게시된 회원 행동강령이 없습니다." });
      res.set("Cache-Control", "no-store");
      return res.json({
        version: policy.version,
        title: policy.title,
        content: policy.content,
        contentEn: policy.contentEn,
        contentZh: policy.contentZh,
        publishedAt: policy.publishedAt.toISOString(),
      });
    } catch {
      return res.status(500).json({ message: "회원 행동강령을 불러오지 못했습니다." });
    }
  });

  app.get(
    "/api/admin/policies/member-code-of-conduct/versions",
    authenticateToken,
    requireAdminOrPermission("page.read"),
    async (_req, res) => {
      try {
        return res.json({ versions: await listMemberCodeOfConductVersions() });
      } catch {
        return res.status(500).json({ message: "회원 행동강령 버전 이력을 불러오지 못했습니다." });
      }
    },
  );

  app.get(
    "/api/admin/policies/member-code-of-conduct/versions/:version",
    authenticateToken,
    requireAdminOrPermission("page.read"),
    async (req, res) => {
      const parsedVersion = z.coerce.number().int().positive().safeParse(req.params.version);
      if (!parsedVersion.success) {
        return res.status(400).json({ message: "올바르지 않은 행동강령 버전입니다." });
      }
      try {
        const version = await getMemberCodeOfConductVersion(parsedVersion.data);
        if (!version) return res.status(404).json({ message: "행동강령 버전을 찾을 수 없습니다." });
        return res.json({
          version: version.version,
          title: version.title,
          content: version.content,
          contentEn: version.contentEn,
          contentZh: version.contentZh,
          publishedAt: version.publishedAt.toISOString(),
          publishedByName: version.publishedByName || "알 수 없음",
        });
      } catch {
        return res.status(500).json({ message: "행동강령 버전을 불러오지 못했습니다." });
      }
    },
  );

  app.post(
    "/api/admin/policies/member-code-of-conduct/publish",
    authenticateToken,
    requireAdminOrPermission("member_code_of_conduct.publish"),
    async (req, res) => {
      const body = z.object({
        content: z.string().min(1).max(100_000).refine((value) => value.trim().length > 0),
        contentEn: z.string().max(100_000).nullable().optional(),
        contentZh: z.string().max(100_000).nullable().optional(),
      }).strict().safeParse(req.body);
      if (!body.success) {
        return res.status(400).json({ message: "행동강령 전문을 확인해주세요." });
      }
      try {
        const published = await publishMemberCodeOfConduct(
          body.data.content,
          req.user!.id,
          body.data.contentEn,
          body.data.contentZh,
        );
        return res.json({
          version: published.version,
          title: published.title,
          publishedAt: published.publishedAt.toISOString(),
        });
      } catch {
        return res.status(500).json({ message: "행동강령 게시에 실패했습니다." });
      }
    },
  );

  // The member service is namespaced away from the legacy members API.
  // Bootstrap exposes feature state so the client can hide disabled features,
  // while the server remains the source of truth for every directory request.
  app.get("/api/member-service/v1/bootstrap", optionalAuthenticateToken, (req, res) => {
    const flags = getMemberServiceFlags();
    return res.json({
      flags,
      locale: typeof req.query.lang === "string" && ["ko", "en", "zh"].includes(req.query.lang)
        ? req.query.lang
        : "ko",
      profileCompletion: null,
    });
  });

  app.get("/api/member-service/v1/directory", optionalAuthenticateToken, async (req, res) => {
    if (!isMemberServiceDirectoryEnabled()) {
      return res.status(404).json({ message: "Member service directory is not available." });
    }

    try {
      const query = z.object({
        q: z.string().trim().max(120).optional(),
        service: z.string().trim().max(80).optional(),
        region: z.string().trim().max(80).optional(),
        organizationType: z.string().trim().max(80).optional(),
        language: z.enum(["ko", "en", "zh"]).default("ko"),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(12),
      }).parse(req.query);

      const result = await listPublicOrganizations(query);
      return res.json(result);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid directory filters." });
      }
      emitOperationalEvent("member_service.directory.failure", "error", {
        correlationId: getCorrelationId(req),
        operation: "public_directory_list",
        reason: "query_failed",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      return res.status(500).json({ message: "Directory could not be loaded." });
    }
  });

  app.get("/api/member-service/v1/directory/:id", (_req, res) => {
    return res.status(404).json({ message: "Public organization details are not available." });
  });

  app.get(
    "/api/member-service/v1/admin/directory",
    authenticateToken,
    requireAdmin,
    async (req, res) => {
      if (!isMemberServiceDirectoryEnabled()) {
        return res.status(404).json({ message: "Member service directory is not available." });
      }

      try {
        const query = memberServiceAdminDirectoryQuerySchema.parse(req.query);
        return res.json(await listAdminOrganizations(query));
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: "Invalid directory filters." });
        }
        emitOperationalEvent("member_service.directory.failure", "error", {
          correlationId: getCorrelationId(req),
          operation: "admin_directory_list",
          reason: "query_failed",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        return res.status(500).json({ message: "Directory could not be loaded." });
      }
    },
  );

  app.get(
    "/api/member-service/v1/admin/directory/:id",
    authenticateToken,
    requireAdmin,
    async (req, res) => {
      if (!isMemberServiceDirectoryEnabled()) {
        return res.status(404).json({ message: "Member service directory is not available." });
      }

      try {
        const id = z.string().uuid().parse(req.params.id);
        const organization = await getAdminOrganization(id);
        if (!organization) {
          return res.status(404).json({ message: "Organization not found." });
        }
        return res.json(organization);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: "Invalid organization ID." });
        }
        emitOperationalEvent("member_service.directory.failure", "error", {
          correlationId: getCorrelationId(req),
          operation: "admin_directory_detail",
          reason: "query_failed",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        return res.status(500).json({ message: "Organization could not be loaded." });
      }
    },
  );

  app.patch(
    "/api/member-service/v1/admin/directory/:id/visibility",
    authenticateToken,
    requireAdmin,
    async (req, res) => {
      if (!isMemberServiceDirectoryEnabled()) {
        return res.status(404).json({ message: "Member service directory is not available." });
      }
      try {
        const id = z.string().uuid().parse(req.params.id);
        const body = memberServiceVisibilityBodySchema.parse(req.body);
        const organization = await setMemberServiceOrganizationVisibility({
          organizationId: id,
          actorId: req.user!.id,
          visible: body.visible,
          correlationId: getCorrelationId(req),
        });
        if (!organization) {
          return res.status(404).json({ message: "Organization not found." });
        }
        return res.json({
          organizationId: organization.id,
          publicApproved: organization.publicApproved,
          isActive: organization.isActive,
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: "Invalid visibility input." });
        }
        if (error instanceof MemberServiceVisibilityError) {
          return res.status(409).json({
            message: "Current verification is required before public exposure.",
            reason: error.reason,
          });
        }
        emitOperationalEvent("member_service.directory.failure", "error", {
          correlationId: getCorrelationId(req),
          operation: "admin_directory_visibility",
          reason: "mutation_failed",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        return res.status(500).json({ message: "Visibility could not be updated." });
      }
    },
  );

  app.get(
    "/api/member-service/v1/operator/review-queue",
    authenticateToken,
    requireAdminOrOperatorAnyPermission("member_service.operator.manage", "member_service.verification.read"),
    async (req, res) => {
      if (!getMemberServiceFlags().operator) {
        return res.status(404).json({ message: "Member service operator tools are not available." });
      }

      try {
        const query = memberServiceReviewQuerySchema.parse(req.query);
        return res.json(await listMemberServiceReviewQueue(query));
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: "Invalid review queue filters." });
        }
        emitOperationalEvent("member_service.operator.failure", "error", {
          correlationId: getCorrelationId(req),
          operation: "review_queue_list",
          reason: "query_failed",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        return res.status(500).json({ message: "Review queue could not be loaded." });
      }
    },
  );

  app.get(
    "/api/member-service/v1/operator/organizations/:id/review",
    authenticateToken,
    requireAdminOrOperatorAnyPermission("member_service.operator.manage", "member_service.verification.read"),
    async (req, res) => {
      if (!getMemberServiceFlags().operator) {
        return res.status(404).json({ message: "Member service operator tools are not available." });
      }

      try {
        const id = z.string().uuid().parse(req.params.id);
        const review = await getMemberServiceOrganizationReview(id);
        if (!review) {
          return res.status(404).json({ message: "Organization review not found." });
        }
        return res.json(review);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: "Invalid organization ID." });
        }
        emitOperationalEvent("member_service.operator.failure", "error", {
          correlationId: getCorrelationId(req),
          operation: "organization_review_detail",
          reason: "query_failed",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        return res.status(500).json({ message: "Organization review could not be loaded." });
      }
    },
  );

  app.get(
    "/api/member-service/v1/operator/review-audits",
    authenticateToken,
    requireAdminOrOperatorPermission("member_service.audit.read"),
    async (req, res) => {
      if (!getMemberServiceFlags().operator) {
        return res.status(404).json({ message: "Member service operator tools are not available." });
      }

      try {
        const query = memberServiceReviewQuerySchema.parse(req.query);
        return res.json(await listMemberServiceReviewAuditHistory(query));
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: "Invalid review audit filters." });
        }
        emitOperationalEvent("member_service.operator.failure", "error", {
          correlationId: getCorrelationId(req),
          operation: "review_audit_list",
          reason: "query_failed",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        return res.status(500).json({ message: "Review history could not be loaded." });
      }
    },
  );

  app.post(
    "/api/member-service/v1/operator/organizations/:id/verify",
    authenticateToken,
    requireAdminOrOperatorAnyPermission("member_service.operator.manage", "member_service.verification.write"),
    async (req, res) => {
      if (!getMemberServiceFlags().operator) {
        return res.status(404).json({ message: "Member service operator tools are not available." });
      }

      try {
        const id = z.string().uuid().parse(req.params.id);
        const body = memberServiceReviewBodySchema.parse(req.body);
        if (body.decision === "approve" && (!body.evidenceUrl || !body.verificationDate)) {
          return res.status(400).json({
            message: "Approval requires an evidence URL and verification date.",
          });
        }
        if (body.verificationDate && body.verificationDate.getTime() > Date.now()) {
          return res.status(400).json({ message: "Verification date cannot be in the future." });
        }

        const organization = await reviewMemberServiceOrganization({
          organizationId: id,
          reviewerId: req.user!.id,
          decision: body.decision,
          evidenceUrl: body.evidenceUrl,
          verificationDate: body.verificationDate,
          note: body.note || undefined,
          correlationId: getCorrelationId(req),
        });
        if (!organization) {
          return res.status(404).json({ message: "Organization is no longer awaiting review." });
        }
        return res.json({
          organizationId: organization.id,
          decision: body.decision,
          publicApproved: organization.publicApproved,
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: "Invalid organization review input." });
        }
        emitOperationalEvent("member_service.operator.failure", "error", {
          correlationId: getCorrelationId(req),
          operation: "organization_review_decision",
          reason: "mutation_failed",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        return res.status(500).json({ message: "Organization review could not be saved." });
      }
    },
  );

  const connectionFeatureEnabled = () => getMemberServiceFlags().connections;
  const connectionOperatorAllowed = async (req: Request, permission: string) => {
    if (req.user?.role === "admin") return true;
    if (req.user?.role !== "operator" || !req.user.id) return false;
    return hasPermission(req.user.id, permission);
  };
  const parseConnectionId = (req: Request) => z.string().uuid().parse(req.params.id);

  app.get("/api/member-service/v1/connections", authenticateToken, async (req, res) => {
    if (!connectionFeatureEnabled()) {
      return res.status(404).json({ message: "Member service connections are not available." });
    }
    try {
      const query = z.object({
        page: z.coerce.number().int().min(1).max(10_000).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(50),
      }).strict().parse(req.query);
      const requests = await listConnectionRequests(req.user!.id, {
        limit: query.limit,
        offset: (query.page - 1) * query.limit,
      });
      return res.json({
        connections: requests.map(toConnectionSummary),
        page: query.page,
        limit: query.limit,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid connection list pagination." });
      }
      emitOperationalEvent("member_service.connection.failure", "error", {
        correlationId: getCorrelationId(req),
        actorId: req.user!.id,
        actorRole: req.user!.role,
        operation: "list",
        reason: "query_failed",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      return res.status(500).json({ message: "Connections could not be loaded." });
    }
  });

  app.post("/api/member-service/v1/connections", authenticateToken, async (req, res) => {
    if (!connectionFeatureEnabled()) {
      return res.status(404).json({ message: "Member service connections are not available." });
    }
    try {
      const request = await createConnectionDraft(
        req.user!.id,
        req.body,
        getCorrelationId(req),
      );
      return res.status(201).json({ connection: toConnectionSummary(request) });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0]?.message || "Invalid connection request." });
      }
      if (error instanceof ConnectionNotFoundError) {
        return res.status(404).json({ message: "Organization not found." });
      }
      emitOperationalEvent("member_service.connection.failure", "error", {
        correlationId: getCorrelationId(req),
        actorId: req.user!.id,
        actorRole: req.user!.role,
        operation: "create",
        reason: "create_failed",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      return res.status(500).json({ message: "Connection request could not be created." });
    }
  });

  app.get("/api/member-service/v1/connections/:id", authenticateToken, async (req, res) => {
    if (!connectionFeatureEnabled()) {
      return res.status(404).json({ message: "Member service connections are not available." });
    }
    try {
      const id = parseConnectionId(req);
      const value = await getConnectionRequest(id);
      const operatorAllowed = await connectionOperatorAllowed(req, CONNECTION_OPERATOR_READ_PERMISSION);
      if (!value || !canReadConnection(value.request, req.user!.id, operatorAllowed)) {
        return res.status(404).json({ message: "Connection request not found." });
      }
      await recordConnectionView(id, req.user!.id, getCorrelationId(req));
      return res.json({
        connection: toConnectionDto(value, {
          requesterId: value.request.requesterId,
          assignedOperatorId: value.request.assignedOperatorId,
          assignedOrganizationUserId: value.request.assignedOrganizationUserId,
          userId: req.user!.id,
          isAuthorizedOperator: operatorAllowed,
        }),
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid connection ID." });
      }
      emitOperationalEvent("member_service.connection.failure", "error", {
        correlationId: getCorrelationId(req),
        actorId: req.user!.id,
        actorRole: req.user!.role,
        operation: "read",
        reason: "query_failed",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      return res.status(500).json({ message: "Connection request could not be loaded." });
    }
  });

  app.patch("/api/member-service/v1/connections/:id", authenticateToken, async (req, res) => {
    if (!connectionFeatureEnabled()) {
      return res.status(404).json({ message: "Member service connections are not available." });
    }
    try {
      const id = parseConnectionId(req);
      const existing = await getConnectionRequest(id);
      if (!existing) return res.status(404).json({ message: "Connection request not found." });

      if (typeof req.body?.status === "string") {
        const operatorAllowed = await connectionOperatorAllowed(req, CONNECTION_OPERATOR_MANAGE_PERMISSION);
        if (!operatorAllowed) return res.status(403).json({ message: "Connection management permission required." });
        const status = z.enum([
          "draft", "submitted", "reviewing", "assigned", "in_progress",
          "completed", "closed", "cancelled", "rejected",
        ]).parse(req.body.status) as ConnectionStatus;
        const updated = await transitionConnectionRequest(
          id,
          req.user!.id,
          status,
          getCorrelationId(req),
        );
        return res.json({ connection: toConnectionSummary(updated) });
      }

      if (existing.request.requesterId !== req.user!.id) {
        return res.status(404).json({ message: "Connection request not found." });
      }
      const updated = await updateConnectionDraft(
        id,
        req.user!.id,
        req.body,
        getCorrelationId(req),
      );
      return res.json({ connection: toConnectionSummary(updated) });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0]?.message || "Invalid connection update." });
      }
      if (error instanceof ConnectionNotFoundError) {
        return res.status(404).json({ message: "Connection request not found." });
      }
      if (error instanceof ConnectionConflictError) {
        return res.status(409).json({ message: error.message });
      }
      emitOperationalEvent("member_service.connection.failure", "error", {
        correlationId: getCorrelationId(req),
        actorId: req.user!.id,
        actorRole: req.user!.role,
        operation: "update",
        reason: "update_failed",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      return res.status(500).json({ message: "Connection request could not be updated." });
    }
  });

  app.post("/api/member-service/v1/connections/:id/submit", authenticateToken, async (req, res) => {
    if (!connectionFeatureEnabled()) {
      return res.status(404).json({ message: "Member service connections are not available." });
    }
    try {
      const id = parseConnectionId(req);
      const updated = await submitConnectionRequest(
        id,
        req.user!.id,
        req.body,
        getCorrelationId(req),
      );
      return res.json({ connection: toConnectionSummary(updated) });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0]?.message || "Invalid submission." });
      }
      if (error instanceof ConnectionNotFoundError) {
        return res.status(404).json({ message: "Connection request not found." });
      }
      if (error instanceof ConnectionConflictError) {
        return res.status(409).json({ message: error.message });
      }
      emitOperationalEvent("member_service.connection.failure", "error", {
        correlationId: getCorrelationId(req),
        actorId: req.user!.id,
        actorRole: req.user!.role,
        operation: "submit",
        reason: "submit_failed",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      return res.status(500).json({ message: "Connection request could not be submitted." });
    }
  });

  app.post("/api/member-service/v1/connections/:id/messages", authenticateToken, async (req, res) => {
    if (!connectionFeatureEnabled()) {
      return res.status(404).json({ message: "Member service connections are not available." });
    }
    try {
      const id = parseConnectionId(req);
      const existing = await getConnectionRequest(id);
      const operatorAllowed = await connectionOperatorAllowed(req, CONNECTION_OPERATOR_READ_PERMISSION);
      if (!existing || !canReadConnection(existing.request, req.user!.id, operatorAllowed)) {
        return res.status(404).json({ message: "Connection request not found." });
      }
      const message = await createConnectionMessage(
        id,
        req.user!.id,
        req.body,
        getCorrelationId(req),
      );
      return res.status(201).json({ message });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0]?.message || "Invalid message." });
      }
      if (error instanceof ConnectionNotFoundError) {
        return res.status(404).json({ message: "Connection request not found." });
      }
      if (error instanceof ConnectionConflictError) {
        return res.status(409).json({ message: error.message });
      }
      emitOperationalEvent("member_service.connection.failure", "error", {
        correlationId: getCorrelationId(req),
        actorId: req.user!.id,
        actorRole: req.user!.role,
        operation: "message",
        reason: "message_failed",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      return res.status(500).json({ message: "Connection message could not be created." });
    }
  });
  
  // Auth routes
  app.get("/api/auth/wechat/start", (req, res) => {
    const config = getWechatConfig();
    if (!config) {
      return res.status(503).json({ message: "WeChat login is not configured." });
    }

    const state = createSignedState(JWT_SECRET!);
    res.setHeader("Set-Cookie", stateCookieHeader(state));
    return res.redirect(302, getWechatAuthorizeUrl(config, state));
  });

  app.get("/api/auth/wechat/callback", async (req, res) => {
    const config = getWechatConfig();
    if (!config) {
      return res.status(503).json({ message: "WeChat login is not configured." });
    }

    const state = typeof req.query.state === "string" ? req.query.state : "";
    const expectedState = getCookieValue(req.headers.cookie, WECHAT_STATE_COOKIE);
    if (!verifySignedState(state, expectedState, JWT_SECRET!)) {
      res.setHeader("Set-Cookie", clearStateCookieHeader());
      emitOperationalEvent("auth.failure", "warn", {
        correlationId: getCorrelationId(req),
        operation: "wechat_callback",
        reason: "invalid_state",
      });
      return res.status(400).json({ message: "WeChat authorization could not be verified." });
    }
    res.setHeader("Set-Cookie", clearStateCookieHeader());

    if (typeof req.query.errcode === "string" || typeof req.query.error === "string") {
      return res.redirect(303, getClientCallbackLocation({ error: "cancelled" }));
    }
    const providerCode = typeof req.query.code === "string" ? req.query.code : "";
    if (!providerCode || providerCode.length > 512) {
      return res.redirect(303, getClientCallbackLocation({ error: "invalid_callback" }));
    }

    try {
      const verifiedIdentity = await exchangeWechatCode(config, providerCode);
      const user = await storage.resolveWechatUser({
        appId: config.appId,
        ...verifiedIdentity,
      });
      const handoffCode = randomBytes(32).toString("base64url");
      await storage.createAuthHandoffCode(
        user.id,
        handoffCode,
        new Date(Date.now() + WECHAT_HANDOFF_TTL_MS),
      );
      return res.redirect(303, getClientCallbackLocation({ code: handoffCode }));
    } catch (error) {
      emitOperationalEvent("auth.failure", "error", {
        correlationId: getCorrelationId(req),
        operation: "wechat_callback",
        reason: "provider_or_account_error",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      return res.redirect(303, getClientCallbackLocation({ error: "provider_unavailable" }));
    }
  });

  app.post("/api/auth/wechat/exchange", async (req, res) => {
    try {
      const { code } = z.object({
        code: z.string().trim().min(1).max(256),
      }).strict().parse(req.body);
      const user = await storage.consumeAuthHandoffCode(code);
      if (!user || !user.isActive) {
        return res.status(400).json({ message: "This WeChat sign-in has expired. Please try again." });
      }
      const token = issueAuthToken(user, JWT_SECRET!);
      return res.json({ user: toSafeUser(user), token });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid WeChat sign-in code." });
      }
      emitOperationalEvent("auth.failure", "error", {
        correlationId: getCorrelationId(req),
        operation: "wechat_exchange",
        reason: "handoff_error",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      return res.status(500).json({ message: "WeChat sign-in could not be completed." });
    }
  });

  app.post("/api/auth/register", async (req, res) => {
    try {
      const requestBody = req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? req.body
        : {};
      const {
        userType: requestedUserType,
        companyData,
        consents: requestedConsents,
        ...baseUserData
      } = requestBody;
      const consents = registrationConsentSchema.parse(requestedConsents);
      const currentPrivacyPolicy = await getCurrentPrivacyPolicy();
      if (!currentPrivacyPolicy) {
        return res.status(503).json({ message: "개인정보처리방침을 확인할 수 없어 가입을 처리할 수 없습니다." });
      }
      if (consents.privacy.policyVersion !== currentPrivacyPolicy.version) {
        return res.status(409).json({ message: "개인정보처리방침이 변경되었습니다. 최신 문안을 확인하고 다시 동의해주세요." });
      }
      const currentCodeOfConduct = await getCurrentMemberCodeOfConduct();
      if (!currentCodeOfConduct) {
        return res.status(503).json({ message: "회원 행동강령을 확인할 수 없어 가입을 처리할 수 없습니다." });
      }
      if (consents.codeOfConduct.policyVersion !== currentCodeOfConduct.version) {
        return res.status(409).json({ message: "회원 행동강령이 변경되었습니다. 최신 전문을 확인하고 다시 동의해주세요." });
      }
      const consentEvidence = [
        consents.terms,
        consents.privacy,
        consents.codeOfConduct,
        consents.codeOfConductProcedure,
      ].map(({ purpose, policyVersion }) => ({
        purpose,
        policyVersion: String(policyVersion),
      }));
      
      // Validate userType from request
      const userTypeSchema = z.enum(['staff', 'company']);
      const userType = userTypeSchema.parse(requestedUserType || 'staff');
      
      // Validate user data
      const userData = insertUserSchema.parse(baseUserData);
      userData.email = normalizedEmailSchema.parse(userData.email);
      passwordSchema.parse(userData.password);
      const existingUser = await storage.getUserByEmail(userData.email);
      
      if (existingUser) {
        return res.status(400).json({ message: "User already exists" });
      }

      let user: User;

      // If company user, create user with member profile atomically
      if (userType === 'company') {
        if (!companyData) {
          return res.status(400).json({ message: "Company information is required for company registration" });
        }
        
        // Validate company data
        const memberPayload = insertMemberSchema.parse({
          companyName: companyData.companyName,
          industry: companyData.business, // Map 'business' to 'industry' field
          country: 'Korea', // Default to Korea
          city: '', // Will be updated by admin
          address: '', // Will be updated by admin
          contactPerson: userData.name, // Use user's name as contact person
          contactEmail: companyData.contactEmail || userData.email, // Fallback to user email
          contactPhone: companyData.contactPhone,
          membershipStatus: 'pending', // Awaiting admin approval
          membershipLevel: 'regular',
          // A newly registered company is not publishable until an admin
          // approves it and explicitly makes it public.
          isPublic: false,
        });

        // Create user and member atomically
        const result = await storage.createUserWithMemberForRegistration(
          { ...userData, userType: 'company' },
          memberPayload,
          consentEvidence,
        );
        user = result.user;
      } else {
        // Staff user - just create user
        user = await storage.createUserForRegistration(
          { ...userData, userType: 'staff' },
          consentEvidence,
        );
      }
      
      const token = issueAuthToken(user, JWT_SECRET!);
      setAuthSessionCookie(res, token);
      res.json({ user: toSafeUser(user) });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      if (error instanceof StaleMemberCodeOfConductConsentError) {
        return res.status(409).json({ message: "회원 행동강령이 변경되었습니다. 최신 전문을 확인하고 다시 동의해주세요." });
      }
      if (error instanceof StalePrivacyPolicyConsentError) {
        return res.status(409).json({ message: "개인정보처리방침이 변경되었습니다. 최신 문안을 확인하고 다시 동의해주세요." });
      }
      if (isUniqueViolation(error)) {
        return res.status(400).json({ message: "User already exists" });
      }
      res.status(500).json({ message: "회원가입 처리 중 오류가 발생했습니다." });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const credentials = z.object({
        email: normalizedEmailSchema,
        password: z.string().min(1, "Email and password required"),
      }).parse(req.body);

      const user = await storage.validateUser(credentials.email, credentials.password);
      if (!user) {
        emitOperationalEvent("auth.failure", "warn", {
          correlationId: getCorrelationId(req),
          operation: "login",
          reason: "invalid_credentials",
        });
        return res.status(401).json({ message: "Invalid credentials" });
      }

      const token = issueAuthToken(user, JWT_SECRET!);
      setAuthSessionCookie(res, token);
      res.json({ user: toSafeUser(user) });
    } catch (error) {
      if (error instanceof z.ZodError) {
        emitOperationalEvent("auth.failure", "warn", {
          correlationId: getCorrelationId(req),
          operation: "login",
          reason: "invalid_credentials",
        });
        return res.status(400).json({ message: "Invalid credentials" });
      }
      emitOperationalEvent("auth.failure", "error", {
        correlationId: getCorrelationId(req),
        operation: "login",
        reason: "login_error",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/auth/logout", authenticateToken, async (req, res) => {
    try {
      const revoked = await storage.revokeUserSessions(req.user!.id);
      if (!revoked) {
        return res.sendStatus(401);
      }
      clearAuthSessionCookie(res);
      return res.status(204).send();
    } catch {
      return res.status(500).json({ message: "Unable to log out" });
    }
  });

  app.get("/api/auth/me", authenticateToken, async (req, res) => {
    try {
      const user = await storage.getUser(req.user!.id);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }
      
      // Get user's membership information
      const membership = await getUserMembershipInfo(req.user!.id);
      const permissions = await getUserPermissions(req.user!.id);
      
      res.json({ 
        ...toSafeUser(user),
        membership: membership || null,
        permissions: Array.from(permissions)
      });
    } catch (error) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  const toPublicSurvey = (
    settings: import("@shared/schema").SurveySettings,
    includeExternalUrl = true,
  ) => ({
    id: settings.id,
    title: settings.title,
    description: settings.description,
    isActive: true,
    ...(includeExternalUrl && settings.externalUrl ? { externalUrl: settings.externalUrl } : {}),
    ...(settings.startsAt ? { startsAt: settings.startsAt } : {}),
    ...(settings.endsAt ? { endsAt: settings.endsAt } : {}),
  });

  app.get("/api/survey", authenticateToken, async (_req, res) => {
    try {
      const now = new Date();
      const surveys = await storage.getActiveSurveySettings(now);
      res.json(surveys
        .filter((settings) => settings.externalUrl && isSurveyVisible(settings, now))
        .map((settings) => toPublicSurvey(settings)));
    } catch (error) {
      emitOperationalEvent("survey.operation", "error", {
        correlationId: getCorrelationId(_req),
        operation: "read",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // Plural alias makes the collection contract explicit while retaining the
  // original endpoint path for existing authenticated clients.
  app.get("/api/surveys", optionalAuthenticateToken, async (req, res) => {
    try {
      const now = new Date();
      const surveys = await storage.getActiveSurveySettings(now);
      res.json(surveys
        .filter((settings) => settings.externalUrl && isSurveyVisible(settings, now))
        .map((settings) => toPublicSurvey(settings, Boolean(req.user))));
    } catch (error) {
      emitOperationalEvent("survey.operation", "error", {
        correlationId: getCorrelationId(req),
        operation: "read",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get(["/api/admin/survey", "/api/admin/surveys"], authenticateToken, requireAdminOrPermission("survey.manage"), async (_req, res) => {
    try {
      const { page, limit, search, status } = surveyQuerySchema.parse(_req.query);
      const result = await storage.getSurveySettingsList({
        limit,
        offset: (page - 1) * limit,
        search,
        status,
      });
      res.json({
        surveys: result.surveys,
        total: result.total,
        page,
        totalPages: Math.ceil(result.total / limit),
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      emitOperationalEvent("survey.operation", "error", {
        correlationId: getCorrelationId(_req),
        operation: "admin_read",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.put("/api/admin/survey", authenticateToken, requireAdminOrPermission("survey.manage"), async (req, res) => {
    try {
      const settings = surveySettingsSchema.parse({ displayOrder: 0, ...req.body });
      const savedSettings = await storage.upsertSurveySettings(settings, req.user!.id);
      const history = await storage.getSurveySettingsHistory({ surveySettingsId: savedSettings.id, limit: 1 });
      res.json({
        ...savedSettings,
        historySnapshotVersion: history.snapshotVersion,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      emitOperationalEvent("survey.operation", "error", {
        correlationId: getCorrelationId(req),
        operation: "update",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post(["/api/admin/survey", "/api/admin/surveys"], authenticateToken, requireAdminOrPermission("survey.manage"), async (req, res) => {
    try {
      const settings = surveySettingsSchema.parse({ displayOrder: 0, ...req.body });
      const created = await storage.createSurveySettings(settings, req.user!.id);
      const history = await storage.getSurveySettingsHistory({
        surveySettingsId: created.id,
        limit: 1,
      });
      res.status(201).json({ ...created, historySnapshotVersion: history.snapshotVersion });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      emitOperationalEvent("survey.operation", "error", {
        correlationId: getCorrelationId(req),
        operation: "create",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.put(
    ["/api/admin/survey/:surveyId", "/api/admin/surveys/:surveyId"],
    authenticateToken,
    requireAdminOrPermission("survey.manage"),
    async (req, res) => {
      try {
        const surveyId = surveyIdSchema.parse(req.params.surveyId);
        const settings = surveySettingsSchema.parse({ displayOrder: 0, ...req.body });
        const updated = await storage.updateSurveySettings(surveyId, settings, req.user!.id);
        if (!updated) return res.status(404).json({ message: "Survey not found" });
        const history = await storage.getSurveySettingsHistory({
          surveySettingsId: updated.id,
          limit: 1,
        });
        res.json({ ...updated, historySnapshotVersion: history.snapshotVersion });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: error.issues[0].message });
        }
        emitOperationalEvent("survey.operation", "error", {
          correlationId: getCorrelationId(req),
          operation: "update",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        res.status(500).json({ message: "Internal server error" });
      }
    },
  );

  app.delete(
    ["/api/admin/survey/:surveyId", "/api/admin/surveys/:surveyId"],
    authenticateToken,
    requireAdminOrPermission("survey.manage"),
    async (req, res) => {
      try {
        const surveyId = surveyIdSchema.parse(req.params.surveyId);
        const deactivated = await storage.deactivateSurveySettings(surveyId, req.user!.id);
        if (!deactivated) return res.status(404).json({ message: "Survey not found" });
        res.json(deactivated);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: error.issues[0].message });
        }
        emitOperationalEvent("survey.operation", "error", {
          correlationId: getCorrelationId(req),
          operation: "deactivate",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        res.status(500).json({ message: "Internal server error" });
      }
    },
  );

  app.get(
    ["/api/admin/survey/history", "/api/admin/surveys/history"],
    authenticateToken,
    requireAdminOrPermission("survey.manage"),
    async (req, res) => {
      try {
        const { page, limit, surveyId, snapshotVersion } = surveyHistoryQuerySchema.parse(req.query);
        const surveySettingsId = surveyIdSchema.parse(surveyId || "default");
        const result = await storage.getSurveySettingsHistory({
          surveySettingsId,
          limit,
          offset: (page - 1) * limit,
          snapshotVersion,
        });
        res.json({
          ...result,
          page,
          totalPages: Math.ceil(result.total / limit),
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: error.issues[0].message });
        }
        emitOperationalEvent("survey.operation", "error", {
          correlationId: getCorrelationId(req),
          operation: "history_read",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        res.status(500).json({ message: "Internal server error" });
      }
    },
  );

  // Profile update schema
  const profileUpdateSchema = z.object({
    name: z.string().trim().min(1).max(100).optional(),
    email: normalizedEmailSchema.optional(),
    weixin: z.string().optional(),
    currentPassword: z.string().optional(),
    newPassword: passwordSchema.optional(),
  }).refine(
    (data) => {
      // If changing password, currentPassword is required
      if (data.newPassword && !data.currentPassword) {
        return false;
      }
      return true;
    },
    { message: "Current password is required to change password" }
  );
  const accountClosureSchema = z.object({
    currentPassword: z.string().min(1, "Current password is required"),
    confirmation: z.enum(["계정을 폐쇄합니다", "DELETE MY ACCOUNT"], {
      error: "The account closure confirmation does not match",
    }),
  }).strict();

  app.patch("/api/auth/profile", authenticateToken, async (req, res) => {
    try {
      const updates = profileUpdateSchema.parse(req.body);
      const user = await storage.getUser(req.user!.id);
      
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      // Verify current password if changing password
      if (updates.newPassword && updates.currentPassword) {
        const validUser = user.email && user.password
          ? await storage.validateUser(user.email, updates.currentPassword)
          : undefined;
        if (!validUser) {
          return res.status(401).json({ message: "Current password is incorrect" });
        }
      }

      // Check email uniqueness if changing email
      if (updates.email && updates.email !== user.email) {
        const existingUser = await storage.getUserByEmail(updates.email);
        if (existingUser) {
          return res.status(409).json({ message: "Email already in use" });
        }
      }

      // Prepare update object
      const updateData: Partial<typeof user> = {};
      if (updates.name) updateData.name = updates.name;
      if (updates.email) updateData.email = updates.email;
      if (updates.weixin !== undefined) updateData.weixin = updates.weixin;
      if (updates.newPassword) {
        const bcrypt = await import('bcrypt');
        updateData.password = await bcrypt.hash(updates.newPassword, 10);
      }

      const updatedUser = await storage.updateUser(req.user!.id, updateData);
      
      if (!updatedUser) {
        return res.status(500).json({ message: "Failed to update profile" });
      }

      if (updates.email || updates.newPassword) {
        // updateUser already increments sessionVersion for email/password
        // changes; clear the browser's now-invalid cookie as well.
        clearAuthSessionCookie(res);
      }
      res.json({ ...toSafeUser(updatedUser) });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      if (isUniqueViolation(error)) {
        return res.status(409).json({ message: "Email already in use" });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  const personalDataExportHandler = async (req: Request, res: Response) => {
    try {
      const exportData = await storage.getPersonalDataExport(req.user!.id);
      if (!exportData) {
        return res.status(404).json({ message: "User not found" });
      }
      // Keep this an explicit allow-list contract. User and registration rows
      // contain security fields or other participants' information.
      return res.json(exportData);
    } catch (error) {
      emitOperationalEvent("auth.failure", "error", {
        correlationId: getCorrelationId(req),
        operation: "personal_data_export",
        reason: "export_error",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      return res.status(500).json({ message: "Unable to export personal data" });
    }
  };

  app.get(
    ["/api/auth/data-export", "/api/auth/export"],
    authenticateToken,
    personalDataExportHandler,
  );

  const closeAccountHandler = async (req: Request, res: Response) => {
    try {
      const { currentPassword } = accountClosureSchema.parse(req.body);
      // Confirmation is validated on the server; the dialog is not a security
      // control and cannot be bypassed by changing the client.
      await storage.closeUserAccount(req.user!.id, currentPassword);
      return res.json({ message: "Account closed successfully" });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      if (error instanceof AccountClosureError) {
        if (error.code === "INVALID_REAUTH") {
          return res.status(401).json({ message: error.message, code: error.code });
        }
        return res.status(409).json({ message: error.message, code: error.code });
      }
      emitOperationalEvent("auth.failure", "error", {
        correlationId: getCorrelationId(req),
        operation: "account_closure",
        reason: "closure_error",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      return res.status(500).json({ message: "Unable to close account" });
    }
  };

  app.post(
    ["/api/auth/close-account", "/api/auth/close"],
    authenticateToken,
    closeAccountHandler,
  );
  app.delete("/api/auth/account", authenticateToken, closeAccountHandler);

  app.get("/api/auth/registrations", authenticateToken, async (req, res) => {
    try {
      const registrations = await storage.getUserRegistrations(req.user!.id);
      res.json(registrations);
    } catch (error) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.patch("/api/auth/registrations/:id", authenticateToken, async (req, res) => {
    try {
      const { id } = req.params;
      
      // Validate UUID format
      const uuidSchema = z.string().uuid();
      const validatedId = uuidSchema.parse(id);

      // The storage command locks the event and registration rows and repeats
      // ownership/state checks inside the transaction.
      const updatedRegistration = await storage.cancelEventRegistration(
        validatedId,
        req.user!.id,
      );
      res.json(updatedRegistration);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid registration ID" });
      }
      if (error instanceof EventRegistrationError) {
        const status = error.code === "REGISTRATION_NOT_FOUND" ? 404
          : error.code === "REGISTRATION_NOT_OWNER" ? 403
            : 409;
        return res.status(status).json({ message: error.message, code: error.code });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // User management routes (Admin only)
  app.get("/api/users", authenticateToken, requireAdmin, async (req, res) => {
    try {
      const { page, limit, search, role, isActive } = userQuerySchema.parse(req.query);
      const result = await storage.getUsers({
        limit,
        offset: (page - 1) * limit,
        search,
        role,
        isActive: isActive === undefined ? undefined : isActive === "true",
      });
      const memberships = await getUserMembershipInfoBatch(
        result.users.map((user) => user.id),
      );

      const usersWithMembership = result.users.map((user) => ({
        ...toSafeUser(user),
        membership: memberships.get(user.id) || null,
      }));
      
      res.json({
        users: usersWithMembership,
        total: result.total,
        page,
        totalPages: Math.ceil(result.total / limit),
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid user query", errors: error.issues });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/users/:id/password-reset", authenticateToken, requireAdmin, async (req, res) => {
    try {
      const userId = z.string().uuid().parse(req.params.id);
      if (userId === req.user!.id) {
        return res.status(400).json({ message: "Use your profile settings to change your own password" });
      }
      const { password } = passwordResetSchema.parse(req.body);
      const updatedUser = await storage.resetUserPassword(userId, password);
      if (!updatedUser) {
        return res.status(404).json({ message: "User not found" });
      }
      if (userId === req.user!.id) {
        clearAuthSessionCookie(res);
      }
      res.json({ message: "User password reset successfully" });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.put("/api/users/:id", authenticateToken, requireAdmin, async (req, res) => {
    try {
      const { role, userType, membershipTier, isActive, name, email } = req.body;
      if (req.params.id === req.user!.id && isActive === false) {
        return res.status(400).json({ message: "You cannot deactivate your own account" });
      }
      const updateData: any = {};
      const accountRole: AccountRole | undefined = role === undefined
        ? undefined
        : z.enum(['admin', 'operator', 'user']).parse(role);
      
      if (accountRole) updateData.role = accountRole;
      if (userType) updateData.userType = userType;
      if (membershipTier) updateData.membershipTier = membershipTier;
      if (typeof isActive === 'boolean') updateData.isActive = isActive;
      if (name) updateData.name = name;
      if (email !== undefined) {
        try {
          updateData.email = normalizedEmailSchema.parse(email);
        } catch {
          return res.status(400).json({ message: "Invalid email format" });
        }
      }
      
      if (Object.keys(updateData).length === 0) {
        return res.status(400).json({ message: "No fields to update" });
      }
      
      const userId = z.string().uuid().parse(req.params.id);
      const updatedUser = await storage.updateUserAuthorization(
        userId,
        updateData,
        accountRole,
      );
      if (!updatedUser) {
        return res.status(404).json({ message: "User not found" });
      }
      if (userId === req.user!.id) {
        clearAuthSessionCookie(res);
      }
      
      res.json({ ...toSafeUser(updatedUser) });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid user role", errors: error.issues });
      }
      if (error instanceof AuthorizationStateError) {
        return res.status(400).json({ message: error.message });
      }
      if (isUniqueViolation(error)) {
        return res.status(409).json({ message: "Email already in use" });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.delete("/api/users/:id", authenticateToken, requireAdmin, async (req, res) => {
    try {
      const userId = z.string().uuid().parse(req.params.id);
      if (userId === req.user!.id) {
        return res.status(400).json({ message: "You cannot delete your own account" });
      }

      const deleted = await storage.deleteUserAccount(userId);
      if (!deleted) {
        return res.status(404).json({ message: "User not found" });
      }
      res.json({ message: "User deleted successfully" });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid user id" });
      }
      if (error instanceof UserDeletionError) {
        return res.status(409).json({ message: error.message, code: error.code });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  const consentEvidenceSubject = async (
    subject: { type: "account" | "inquiry"; id: string },
    action: "view" | "export",
    req: Request,
    res: Response,
  ): Promise<{
    subject: { type: "account" | "inquiry"; id: string };
    evidence: Array<{
      id: string;
      purpose: string;
      policyVersion: string;
      consentedAt: Date;
    }>;
  } | undefined> => {
    const exists = subject.type === "account"
      ? await storage.getUser(subject.id)
      : await storage.getInquiry(subject.id);
    if (!exists) {
      res.status(404).json({
        message: subject.type === "account" ? "Account not found" : "Inquiry not found",
      });
      return undefined;
    }

    const evidence = await storage.getConsentEvidence(
      subject.type === "account" ? { userId: subject.id } : { inquiryId: subject.id },
    );
    await storage.recordConsentEvidenceAccess(req.user!.id, subject.type, subject.id, action);

    return { subject, evidence };
  };

  const parseConsentEvidenceSubject = (req: Request) => {
    const parsed = consentEvidenceSubjectQuerySchema.parse(req.query);
    return parsed.userId
      ? { type: "account" as const, id: parsed.userId }
      : { type: "inquiry" as const, id: parsed.inquiryId! };
  };

  const toConsentEvidenceResponse = (result: {
    subject: { type: "account" | "inquiry"; id: string };
    evidence: Array<{
      id: string;
      purpose: string;
      policyVersion: string;
      consentedAt: Date;
    }>;
  }) => ({
    subject: result.subject,
    evidence: result.evidence.map((entry) => ({
      id: entry.id,
      purpose: entry.purpose,
      policyVersion: entry.policyVersion,
      consentedAt: entry.consentedAt.toISOString(),
    })),
  });

  const escapeCsv = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const consentEvidenceCsv = (
    result: ReturnType<typeof toConsentEvidenceResponse>,
    conductPolicyContentByVersion: Record<string, string>,
  ) => [
    ["subject_type", "subject_id", "purpose", "policy_version", "consented_at", "policy_content"].join(","),
    ...result.evidence.map((entry) => [
      result.subject.type,
      result.subject.id,
      entry.purpose,
      entry.policyVersion,
      entry.consentedAt,
      entry.purpose === "account_code_of_conduct" ||
      entry.purpose === "account_code_of_conduct_procedure"
        ? conductPolicyContentByVersion[entry.policyVersion] || ""
        : "",
    ].map(escapeCsv).join(",")),
  ].join("\r\n");

  app.get(
    "/api/admin/consent-evidence/access-log",
    authenticateToken,
    requireAdmin,
    async (req, res) => {
      try {
        const { page, limit, subjectType, subjectId, action } =
          consentEvidenceAccessLogQuerySchema.parse(req.query);
        const result = await storage.getConsentEvidenceAccessLog({
          subjectType,
          subjectId,
          action,
          limit,
          offset: (page - 1) * limit,
        });
        res.json({
          entries: result.entries.map((entry) => ({
            id: entry.id,
            adminUserId: entry.adminUserId,
            subjectType: entry.subjectType,
            subjectId: entry.subjectId,
            action: entry.action,
            accessedAt: entry.accessedAt.toISOString(),
            retentionHoldUntil: entry.retentionHoldUntil?.toISOString() ?? null,
          })),
          total: result.total,
          page,
          totalPages: Math.ceil(result.total / limit),
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: "Invalid consent evidence access log query", errors: error.issues });
        }
        emitOperationalEvent("consent_evidence.operation", "error", {
          correlationId: getCorrelationId(req),
          operation: "access_log",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        res.status(500).json({ message: "Unable to read consent evidence access history" });
      }
    },
  );

  app.patch(
    "/api/admin/consent-evidence/access-log/:id/retention-hold",
    authenticateToken,
    requireAdmin,
    async (req, res) => {
      try {
        const id = z.string().uuid().parse(req.params.id);
        const { holdUntil } =
          consentEvidenceAccessLogRetentionHoldSchema.parse(req.body);
        const updated = await storage.setConsentEvidenceAccessLogRetentionHold(
          id,
          holdUntil,
        );
        if (!updated) {
          return res.status(404).json({ message: "Access history record not found" });
        }
        res.json({
          id,
          retentionHoldUntil: holdUntil?.toISOString() ?? null,
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({
            message: "Invalid consent evidence retention hold",
            errors: error.issues,
          });
        }
        emitOperationalEvent("consent_evidence.operation", "error", {
          correlationId: getCorrelationId(req),
          operation: "retention_hold",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        res.status(500).json({ message: "Unable to update consent evidence retention hold" });
      }
    },
  );

  app.get(
    [
      "/api/admin/consent-evidence",
      "/api/admin/users/:id/consent-evidence",
      "/api/admin/inquiries/:id/consent-evidence",
    ],
    authenticateToken,
    requireAdmin,
    async (req, res) => {
      try {
        const subject = req.params.id
          ? {
              type: req.path.includes("/inquiries/") ? "inquiry" as const : "account" as const,
              id: z.string().uuid().parse(req.params.id),
            }
          : parseConsentEvidenceSubject(req);
        const result = await consentEvidenceSubject(subject, "view", req, res);
        if (!result || res.headersSent) return;
        res.json(toConsentEvidenceResponse(result));
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: error.issues[0]?.message || "Invalid consent evidence subject" });
        }
        emitOperationalEvent("consent_evidence.operation", "error", {
          correlationId: getCorrelationId(req),
          operation: "view",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        res.status(500).json({ message: "Unable to read consent evidence" });
      }
    },
  );

  app.get(
    [
      "/api/admin/consent-evidence/export",
      "/api/admin/users/:id/consent-evidence/export",
      "/api/admin/inquiries/:id/consent-evidence/export",
    ],
    authenticateToken,
    requireAdmin,
    async (req, res) => {
      try {
        const subject = req.params.id
          ? {
              type: req.path.includes("/inquiries/") ? "inquiry" as const : "account" as const,
              id: z.string().uuid().parse(req.params.id),
            }
          : parseConsentEvidenceSubject(req);
        const result = await consentEvidenceSubject(subject, "export", req, res);
        if (!result || res.headersSent) return;
        const response = toConsentEvidenceResponse(result);
        const conductVersions = Array.from(new Set(
          response.evidence
            .filter((entry) =>
              entry.purpose === "account_code_of_conduct" ||
              entry.purpose === "account_code_of_conduct_procedure",
            )
            .map((entry) => entry.policyVersion),
        ));
        const conductPolicyContentByVersion: Record<string, string> = {};
        await Promise.all(conductVersions.map(async (version) => {
          const policy = await getMemberCodeOfConductVersion(Number(version));
          if (policy) conductPolicyContentByVersion[version] = policy.content;
        }));
        res
          .status(200)
          .set({
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="consent-evidence-${subject.type}-${subject.id}.csv"`,
          })
          .send(`\uFEFF${consentEvidenceCsv(response, conductPolicyContentByVersion)}`);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: error.issues[0]?.message || "Invalid consent evidence subject" });
        }
        emitOperationalEvent("consent_evidence.operation", "error", {
          correlationId: getCorrelationId(req),
          operation: "export",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        res.status(500).json({ message: "Unable to export consent evidence" });
      }
    },
  );

  app.put("/api/users/:id/membership", authenticateToken, requireAdmin, async (req, res) => {
    try {
      // Validate request body with Zod
      const membershipUpdateSchema = z.object({
        tierId: z.string().uuid(),
        roleId: z.string().uuid(),
      });

      const { tierId, roleId } = membershipUpdateSchema.parse(req.body);
      const userId = z.string().uuid().parse(req.params.id);
      
      // Validate userId is UUID
      const userIdSchema = z.string().uuid();
      userIdSchema.parse(userId);
      
      const updatedUser = await storage.updateUserMembership(userId, tierId, roleId);
      if (!updatedUser) {
        return res.status(404).json({ message: "User not found" });
      }
      if (userId === req.user!.id) {
        clearAuthSessionCookie(res);
      }

      // Get updated membership info
      const membership = await getUserMembershipInfo(userId);
      
      res.json({
        success: true,
        membership,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid request data", errors: error.issues });
      }
      if (error instanceof AuthorizationStateError) {
        return res.status(400).json({ message: error.message });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // Members routes
  app.get("/api/members", optionalAuthenticateToken, async (req, res) => {
    try {
      const { country, industry, membershipLevel, membershipStatus, search, admin, page, limit } = memberQuerySchema.parse(req.query);
      const adminRequested = admin === "true";
      if (adminRequested && req.user?.role !== "admin") {
        return res.status(403).json({ message: "Admin access required" });
      }
      const offset = (page - 1) * limit;
      
      const result = await storage.getMembers({
        country,
        industry,
        membershipLevel,
        membershipStatus,
        search,
        admin: adminRequested,
        limit,
        offset,
      });
      
      res.json({
        members: adminRequested
          ? result.members
          : result.members.map(toPublicMember),
        total: result.total,
        page,
        totalPages: Math.ceil(result.total / limit),
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid member query", errors: error.issues });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get("/api/members/me", authenticateToken, async (req, res) => {
    try {
      const member = await storage.getMemberByUserId(req.user!.id);
      if (!member) {
        return res.status(404).json({ message: "Member profile not found" });
      }
      res.json(toOwnMember(member));
    } catch (error) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get(
    "/api/members/:id/brochures/:kind",
    authenticateToken,
    async (req, res) => {
      try {
        const memberId = z.string().uuid().parse(req.params.id);
        const kind = z.enum(["company", "product"]).parse(req.params.kind);
        const member = await storage.getMember(memberId);
        if (!member || (
          req.user?.role !== "admin" &&
          (!member.isPublic || member.membershipStatus !== "active")
        )) {
          return res.sendStatus(404);
        }
        const objectPath = kind === "company"
          ? member.companyBrochureUrl
          : member.productBrochureUrl;
        if (!objectPath) return res.sendStatus(404);

        const objectStorageService = new ObjectStorageService();
        const normalizedPath = objectStorageService.normalizeObjectEntityPath(objectPath);
        const objectFile = await objectStorageService.getObjectEntityFile(normalizedPath);
        const policy = await objectStorageService.getObjectEntityAclPolicy(objectFile);
        if (!policy) return res.sendStatus(404);
        await objectStorageService.downloadObject(objectFile, res, 0, {
          publicCache: false,
          correlationId: getCorrelationId(req),
        });
      } catch (error) {
        if (error instanceof z.ZodError) return res.sendStatus(404);
        emitOperationalEvent("storage.failure", "error", {
          correlationId: getCorrelationId(req),
          operation: "member_brochure_download",
          errorType: error instanceof Error ? error.name : "UnknownError",
          result: "failed",
        });
        return res.sendStatus(404);
      }
    },
  );

  app.get("/api/members/:id", optionalAuthenticateToken, async (req, res) => {
    try {
      const memberId = z.string().uuid().parse(req.params.id);
      const member = await storage.getMember(memberId);
      if (!member) {
        return res.status(404).json({ message: "Member not found" });
      }

      // This is the public directory detail endpoint. Owners can use /me for
      // their private profile; they must not make pending/inactive records
      // observable through a public UUID lookup.
      if (req.user?.role !== "admin"
        && (!member.isPublic || member.membershipStatus !== "active")) {
        return res.status(404).json({ message: "Member not found" });
      }

      res.json(req.user?.role === "admin" ? member : toPublicMember(member));
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid member ID" });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/members", authenticateToken, async (req, res) => {
    try {
      const profileData = memberProfileSchema.parse(req.body);
      const member = await storage.createMember({
        ...profileData,
        userId: req.user!.id,
        membershipStatus: "pending",
        membershipLevel: "regular",
        isPublic: false,
      });
      res.status(201).json(toOwnMember(member));
    } catch (error) {
      res.status(400).json({ message: error instanceof Error ? error.message : "Invalid data" });
    }
  });

  app.put("/api/members/:id", authenticateToken, async (req, res) => {
    try {
      const memberId = z.string().uuid().parse(req.params.id);
      const member = await storage.getMember(memberId);
      if (!member) {
        return res.status(404).json({ message: "Member not found" });
      }
      
      // Admin lifecycle mutations use /api/admin/members/:id. Keeping this
      // route owner-only prevents a broad insert schema from becoming an
      // accidental authorization API.
      if (member.userId !== req.user!.id) {
        return res.status(403).json({ message: "Unauthorized" });
      }

      const updateData = memberProfileSchema.partial().parse(req.body);
      const objectStorageService = new ObjectStorageService();
      for (const brochurePath of [
        updateData.companyBrochureUrl,
        updateData.productBrochureUrl,
      ]) {
        if (!brochurePath) continue;
        const normalizedPath = objectStorageService.normalizeObjectEntityPath(brochurePath);
        const objectFile = await objectStorageService.getObjectEntityFile(normalizedPath);
        const [policy, metadata] = await Promise.all([
          objectStorageService.getObjectEntityAclPolicy(objectFile),
          objectFile.getMetadata().then(([objectMetadata]) => objectMetadata),
        ]);
        const fileSize = Number(metadata.size);
        if (
          !policy ||
          policy.owner !== req.user!.id ||
          policy.visibility !== "private" ||
          metadata.contentType !== "application/pdf" ||
          !Number.isFinite(fileSize) ||
          fileSize > 20 * 1024 * 1024
        ) {
          return res.status(403).json({ message: "Brochure must be a private PDF uploaded by your account." });
        }
      }
      const updatedMember = await storage.updateMember(memberId, updateData);
      res.json(updatedMember ? toOwnMember(updatedMember) : null);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(400).json({ message: error instanceof Error ? error.message : "Invalid data" });
    }
  });

  app.get("/api/admin/members", authenticateToken, requireAdminOrPermission("member.read"), async (req, res) => {
    try {
      const { country, industry, membershipLevel, membershipStatus, search, page, limit } = memberQuerySchema
        .parse(req.query);
      const result = await storage.getMembers({
        country,
        industry,
        membershipLevel,
        membershipStatus,
        search,
        admin: true,
        limit,
        offset: (page - 1) * limit,
      });
      res.json({
        members: result.members,
        total: result.total,
        page,
        totalPages: Math.ceil(result.total / limit),
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid member query", errors: error.issues });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/admin/members", authenticateToken, requireAdminOrPermission("member.create"), async (req, res) => {
    try {
      const memberData = memberAdminSchema.parse(req.body);
      const member = await storage.createMember(memberData);
      res.status(201).json(toAdminMember(member));
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(400).json({ message: error instanceof Error ? error.message : "Invalid member data" });
    }
  });

  app.get("/api/admin/members/:id", authenticateToken, requireAdminOrPermission("member.read"), async (req, res) => {
    try {
      const memberId = z.string().uuid().parse(req.params.id);
      const member = await storage.getMember(memberId);
      if (!member) {
        return res.status(404).json({ message: "Member not found" });
      }
      res.json(member);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid member ID" });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.put("/api/admin/members/:id", authenticateToken, requireAdminOrPermission("member.update"), async (req, res) => {
    try {
      const memberId = z.string().uuid().parse(req.params.id);
      const member = await storage.getMember(memberId);
      if (!member) {
        return res.status(404).json({ message: "Member not found" });
      }
      const updateData = memberAdminSchema.partial().parse(req.body);
      const updatedMember = await storage.updateMember(memberId, updateData);
      res.json(updatedMember);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(400).json({ message: error instanceof Error ? error.message : "Invalid data" });
    }
  });

  app.delete("/api/members/:id", authenticateToken, requireAdminOrPermission("member.delete"), async (req, res) => {
    try {
      const memberId = z.string().uuid().parse(req.params.id);
      const member = await storage.getMember(memberId);
      if (!member) {
        return res.status(404).json({ message: "Member not found" });
      }
      
      await storage.deleteMember(memberId);
      res.json({ message: "Member deleted successfully" });
    } catch (error) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // User registrations (used by Dashboard)
  app.get("/api/user/registrations", authenticateToken, async (req, res) => {
    try {
      const registrations = await storage.getUserRegistrations(req.user!.id);
      res.json(registrations);
    } catch (error) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // Inquiries routes
  app.post("/api/inquiries", inquiryCreateLimiter, async (req, res) => {
    try {
      const requestBody = req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? req.body
        : {};
      const { privacyConsent, ...inquiryBody } = requestBody;
      const consent = inquiryConsentSchema.parse(privacyConsent);
      const currentPrivacyPolicy = await getCurrentPrivacyPolicy();
      if (!currentPrivacyPolicy) {
        return res.status(503).json({ message: "개인정보처리방침을 확인할 수 없어 문의를 접수할 수 없습니다." });
      }
      if (consent.policyVersion !== currentPrivacyPolicy.version) {
        return res.status(409).json({ message: "개인정보처리방침이 변경되었습니다. 최신 문안을 확인하고 다시 동의해주세요." });
      }
      const inquiryData = insertInquirySchema.parse(inquiryBody);
      const inquiry = await storage.createInquiry(inquiryData, {
        purpose: consent.purpose,
        policyVersion: consent.policyVersion,
      });
      res.status(201).json(inquiry);
    } catch (error) {
      if (error instanceof DuplicateInquiryError) {
        return res.status(429).json({ message: "A matching inquiry was submitted recently" });
      }
      if (error instanceof StalePrivacyPolicyConsentError) {
        return res.status(409).json({ message: "개인정보처리방침이 변경되었습니다. 최신 문안을 확인하고 다시 동의해주세요." });
      }
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0]?.message || "Invalid inquiry data" });
      }
      res.status(500).json({ message: "Unable to submit inquiry" });
    }
  });

  app.get("/api/inquiries", authenticateToken, requireAdminOrPermission("inquiry.read"), async (req, res) => {
    try {
      const { status, category, search, page, limit } = inquiryQuerySchema.parse(req.query);
      const offset = (page - 1) * limit;
      
      const result = await storage.getInquiries({
        status,
        category,
        search,
        limit,
        offset,
      });
      
      res.json({
        inquiries: result.inquiries,
        total: result.total,
        page,
        totalPages: Math.ceil(result.total / limit),
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid inquiry query", errors: error.issues });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get("/api/inquiries/:id", authenticateToken, requireAdminOrPermission("inquiry.read"), async (req, res) => {
    try {
      const inquiryId = inquiryIdSchema.parse(req.params.id);
      const inquiry = await storage.getInquiryWithReplies(inquiryId);
      if (!inquiry) {
        return res.status(404).json({ message: "Inquiry not found" });
      }
      res.json(inquiry);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid inquiry ID" });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.put("/api/inquiries/:id", authenticateToken, requireAdminOrPermission("inquiry.respond"), async (req, res) => {
    try {
      const inquiryId = inquiryIdSchema.parse(req.params.id);
      const updateData = inquiryUpdateSchema.parse(req.body);
      if (req.user?.role !== 'admin' && Object.keys(updateData).some((key) => key !== 'status')) {
        return res.status(403).json({
          message: 'Operators may only change inquiry status',
        });
      }
      const inquiry = await storage.updateInquiry(inquiryId, updateData);
      if (!inquiry) {
        return res.status(404).json({ message: "Inquiry not found" });
      }
      res.json(inquiry);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0]?.message || "Invalid inquiry update" });
      }
      res.status(500).json({ message: "Unable to update inquiry" });
    }
  });

  app.delete("/api/inquiries/:id", authenticateToken, requireAdmin, async (req, res) => {
    try {
      const inquiryId = inquiryIdSchema.parse(req.params.id);
      const inquiry = await storage.getInquiry(inquiryId);
      if (!inquiry) {
        return res.status(404).json({ message: "Inquiry not found" });
      }
      
      await storage.deleteInquiry(inquiryId);
      res.json({ message: "Inquiry deleted successfully" });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid inquiry ID" });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/inquiries/:id/reply", authenticateToken, requireAdminOrPermission("inquiry.respond"), inquiryReplyLimiter, async (req, res) => {
    try {
      const inquiryId = inquiryIdSchema.parse(req.params.id);
      const { message, sendEmail } = inquiryReplyRequestSchema.parse(req.body);

      const inquiry = await storage.getInquiry(inquiryId);
      if (!inquiry) {
        return res.status(404).json({ message: "Inquiry not found" });
      }

      const replyData = insertInquiryReplySchema.parse({
        inquiryId,
        message,
        respondedBy: req.user!.id,
      });

      const reply = await storage.createInquiryReply(replyData);

      let emailSent = false;
      if (sendEmail) {
        const emailContent = emailService.generateInquiryReplyEmail(
          inquiry.subject,
          inquiry.message,
          message,
          inquiry.name
        );

        emailSent = await emailService.sendEmail({
          to: inquiry.email,
          subject: `[한국 사천-충칭 총상회] ${inquiry.subject} - 답변`,
          html: emailContent.html,
          text: emailContent.text,
        }, { correlationId: getCorrelationId(req) });

        await storage.updateInquiryReplyEmailStatus(reply.id, emailSent);
      }

      const updatedInquiry = await storage.getInquiryWithReplies(inquiryId);
      res.status(201).json({ inquiry: updatedInquiry, emailSent });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0]?.message || "Invalid inquiry reply" });
      }
      // Do not serialize request data or provider errors into application logs.
      emitOperationalEvent("inquiry.reply", "error", {
        correlationId: getCorrelationId(req),
        operation: "create_inquiry_reply",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Unable to create inquiry reply" });
    }
  });

  // Partners routes
  app.get("/api/partners", optionalAuthenticateToken, async (req, res) => {
    try {
      const parsedQuery = partnerQuerySchema.parse(req.query);
      const isAdminRequested = parsedQuery.admin === "true";
      const canManagePartners = req.user?.role === "admin"
        || (req.user?.id ? await hasPermission(req.user.id, "partner.manage") : false);
      if (isAdminRequested && !canManagePartners) {
        return res.status(403).json({ message: "Admin access required" });
      }

      const result = await storage.getPartners({
        active: isAdminRequested
          ? parsedQuery.isActive === undefined ? undefined : parsedQuery.isActive === "true"
          : true,
        search: parsedQuery.search,
        category: isAdminRequested ? parsedQuery.category : undefined,
        limit: parsedQuery.limit,
        offset: (parsedQuery.page - 1) * parsedQuery.limit,
      });

      // Do not let legacy rows with invalid links reach the public browser
      // surface. New writes are validated by insert/updatePartnerSchema, but
      // older data may predate that contract.
      const responsePartners = isAdminRequested
        ? result.partners
        : result.partners
          .filter((partner) => partnerUrlSchema.safeParse(partner.logo).success)
          .map((partner) => ({
            ...partner,
            website: partner.website && partnerUrlSchema.safeParse(partner.website).success
              ? partner.website
              : null,
          }));
      res.json({
        partners: responsePartners,
        total: result.total,
        page: parsedQuery.page,
        totalPages: Math.ceil(result.total / parsedQuery.limit),
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid partner query", errors: error.issues });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/partners", authenticateToken, requireAdminOrPermission("partner.manage"), async (req, res) => {
    try {
      const partnerData = insertPartnerSchema.parse(req.body);
      const partner = await storage.createPartner(partnerData);
      res.status(201).json(partner);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0]?.message || "Invalid partner data" });
      }
      emitOperationalEvent("partner.operation", "error", {
        correlationId: getCorrelationId(req),
        operation: "create",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.put("/api/partners/:id", authenticateToken, requireAdminOrPermission("partner.manage"), async (req, res) => {
    try {
      const id = partnerIdSchema.parse(req.params.id);
      const partner = await storage.getPartner(id);
      if (!partner) {
        return res.status(404).json({ message: "Partner not found" });
      }
      
      const updateData = updatePartnerSchema.parse(req.body);
      const updatedPartner = await storage.updatePartner(id, updateData);
      res.json(updatedPartner);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0]?.message || "Invalid partner data" });
      }
      emitOperationalEvent("partner.operation", "error", {
        correlationId: getCorrelationId(req),
        operation: "update",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.delete("/api/partners/:id", authenticateToken, requireAdminOrPermission("partner.manage"), async (req, res) => {
    try {
      const id = partnerIdSchema.parse(req.params.id);
      const partner = await storage.getPartner(id);
      if (!partner) {
        return res.status(404).json({ message: "Partner not found" });
      }
      
      await storage.deletePartner(id);
      res.json({ message: "Partner deleted successfully" });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid partner ID" });
      }
      emitOperationalEvent("partner.operation", "error", {
        correlationId: getCorrelationId(req),
        operation: "delete",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // Organization Members routes
  app.get("/api/organization-members", optionalAuthenticateToken, async (req, res) => {
    try {
      const parsedQuery = organizationMemberQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        return res.status(400).json({ message: "Invalid organization member query" });
      }

      const { category, isActive, search, page, limit } = parsedQuery.data;
      const isAdmin = req.user?.role === 'admin';
      const isExecutiveOperator = req.user?.role === 'operator'
        && await hasPermission(req.user.id, executivePermissions.read);
      if (isActive === 'false' && !isAdmin && !isExecutiveOperator) {
        return res.status(403).json({ message: "Administrative access required" });
      }
      if (isExecutiveOperator && category && !isExecutiveManagementCategory(category)) {
        return res.status(403).json({ message: "Operators may only manage executives" });
      }

      // The admin UI uses isActive=false to request the complete management
      // list. Public and non-management requests always remain active-only.
      const result = await storage.getOrganizationMembers({
        category,
        search,
        categories: isExecutiveOperator && !category ? ORGANIZATION_CATEGORY_ORDER.filter(
          (memberCategory) => isExecutiveManagementCategory(memberCategory),
        ) : undefined,
        isActive: (isAdmin || isExecutiveOperator) && isActive === 'false' ? undefined : true,
        limit,
        offset: (page - 1) * limit,
      });
      res.json({
        members: result.members,
        total: result.total,
        page,
        totalPages: Math.ceil(result.total / limit),
      });
    } catch (error) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get("/api/organization-members/:id", optionalAuthenticateToken, async (req, res) => {
    try {
      const parsedId = organizationMemberIdSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        return res.status(400).json({ message: "Invalid organization member id" });
      }

      const member = await storage.getOrganizationMember(parsedId.data);
      // Do not reveal whether an inactive record exists to public callers.
      const isExecutiveOperator = req.user?.role === 'operator'
        && await hasPermission(req.user.id, executivePermissions.read);
      if (!member) {
        return res.status(404).json({ message: "Organization member not found" });
      }
      if (isExecutiveOperator && !isExecutiveManagementCategory(member.category)) {
        return res.status(403).json({ message: "Operators may only manage executives" });
      }
      if (req.user?.role !== 'admin' && !isExecutiveOperator && !member.isActive) {
        return res.status(404).json({ message: "Organization member not found" });
      }
      res.json(member);
    } catch (error) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.put(
    "/api/organization-members/reorder",
    authenticateToken,
    requireAdminOrOperatorPermission(executivePermissions.update),
    async (req, res) => {
      try {
        const { category, memberIds } = organizationMemberReorderSchema.parse(req.body);
        if (req.user?.role !== 'admin' && !isExecutiveManagementCategory(category)) {
          return res.status(403).json({ message: "Operators may only manage executives" });
        }

        const members = await storage.reorderOrganizationMembers(category, memberIds);
        res.json(members);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: error.issues[0].message });
        }
        res.status(400).json({
          message: error instanceof Error ? error.message : "Invalid organization member order",
        });
      }
    },
  );

  app.post(
    "/api/organization-members",
    authenticateToken,
    requireAdminOrOperatorPermission(executivePermissions.create),
    async (req, res) => {
      try {
        const memberData = insertOrganizationMemberSchema.parse(req.body);
        if (req.user?.role !== 'admin' && memberData.category !== executiveCategory) {
          return res.status(403).json({ message: "Operators may only manage executives" });
        }
        const member = await storage.createOrganizationMember(memberData);
        res.status(201).json(member);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: error.issues[0].message });
        }
        res.status(400).json({ message: error instanceof Error ? error.message : "Invalid data" });
      }
    }
  );

  app.put(
    "/api/organization-members/:id",
    authenticateToken,
    requireAdminOrOperatorPermission(executivePermissions.update),
    async (req, res) => {
      try {
        const memberId = organizationMemberIdSchema.parse(req.params.id);
        const member = await storage.getOrganizationMember(memberId);
        if (!member) {
          return res.status(404).json({ message: "Organization member not found" });
        }

        const updateData = insertOrganizationMemberSchema.partial().parse(req.body);
        if (req.user?.role !== 'admin') {
          if (!isExecutiveManagementCategory(member.category)
            || (updateData.category && !isExecutiveManagementCategory(updateData.category))) {
            return res.status(403).json({ message: "Operators may only manage executives" });
          }
        }
        const updatedMember = await storage.updateOrganizationMember(memberId, updateData);
        res.json(updatedMember);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: error.issues[0].message });
        }
        res.status(400).json({ message: error instanceof Error ? error.message : "Invalid data" });
      }
    }
  );

  app.delete("/api/organization-members/:id", authenticateToken, requireAdmin, async (req, res) => {
    try {
      const memberId = organizationMemberIdSchema.parse(req.params.id);
      const member = await storage.getOrganizationMember(memberId);
      if (!member) {
        return res.status(404).json({ message: "Organization member not found" });
      }
      
      await storage.deleteOrganizationMember(memberId);
      res.json({ message: "Organization member deleted successfully" });
    } catch (error) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // Admin routes
  app.get("/api/admin/dashboard", authenticateToken, requireAdmin, async (req, res) => {
    try {
      const adminPostAccess = await storage.getPostAccessContext(req.user!.id, true);
      res.json(await storage.getAdminDashboardSnapshot(adminPostAccess));
    } catch (error) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // Object Storage routes (Reference: blueprint:javascript_object_storage)
  // Endpoint for getting upload URL for managed content
  app.post(
    "/api/objects/upload",
    authenticateToken,
    requireManagedContentUploadAccess(),
    async (req, res) => {
    try {
      const contentType = z.object({
        contentType: z.string().trim().max(255).optional(),
      }).strict().parse(req.body || {}).contentType;
      const ownedMember = await storage.getMemberByUserId(req.user!.id);
      const hasStaffUploadAccess = req.user!.role === "admin" ||
        await hasAnyPermission(req.user!.id, [...managedContentPermissionKeys]);
      if (ownedMember && !hasStaffUploadAccess && contentType !== "application/pdf") {
        return res.status(400).json({ error: "Member brochures must be PDF files." });
      }
      const objectStorageService = new ObjectStorageService();
      const upload = await objectStorageService.createObjectUploadIntent(
        req.user!.id,
        contentType,
      );
      res.json(upload);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: "Invalid upload parameters" });
      }
      emitOperationalEvent("storage.failure", "error", {
        correlationId: getCorrelationId(req),
        operation: "upload_url",
        errorType: error instanceof Error ? error.name : "UnknownError",
        result: "failed",
      });
      res.status(500).json({ error: "Internal server error" });
    }
    },
  );

  // Endpoint for setting ACL after upload for managed content
  app.put(
    "/api/images",
    authenticateToken,
    requireManagedContentUploadAccess(),
    async (req, res) => {
    const aclPayloadSchema = z.object({
      imageURL: z.string().min(1),
      visibility: z.enum(["public", "private"]).default("private"),
      uploadIntent: z.string().min(1).optional(),
    }).strict();

    const parsedPayload = aclPayloadSchema.safeParse(req.body);
    if (!parsedPayload.success) {
      return res.status(400).json({ error: "imageURL and a valid visibility are required" });
    }

    const userId = req.user?.id || '';

    try {
      const objectStorageService = new ObjectStorageService();
      const objectPath = objectStorageService.normalizeObjectEntityPath(
        parsedPayload.data.imageURL,
      );
      const linkedPost = await storage.getPostByObjectPath(objectPath);
      const linkedPostPermission = linkedPost
        ? getPostPermissionKey(linkedPost.postType, "update")
        : undefined;
      const canEditLinkedPost = req.user?.role === "admin" ||
        Boolean(linkedPostPermission && await hasPermission(userId, linkedPostPermission));
      const ownedMember = await storage.getMemberByUserId(userId);
      const memberOnlyUpload = Boolean(
        ownedMember &&
        req.user?.role !== "admin" &&
        !canEditLinkedPost,
      );
      const hasValidUploadIntent = Boolean(
        parsedPayload.data.uploadIntent &&
        objectStorageService.verifyObjectUploadIntent(
          parsedPayload.data.uploadIntent,
          userId,
          objectPath,
        ),
      );

      // A path is only an identifier. New objects require the signed intent
      // issued to this caller; existing linked resources may be updated by a
      // caller who can edit the owning post.
      if (!hasValidUploadIntent && !canEditLinkedPost) {
        return res.status(403).json({ error: "Object upload intent or linked post edit permission required" });
      }

      const objectFile = await objectStorageService.getObjectEntityFile(objectPath);
      const existingPolicy = await objectStorageService.getObjectEntityAclPolicy(objectFile);
      if (!canMutateObjectAcl({
        ownerId: userId,
        existingOwner: existingPolicy?.owner,
        hasValidUploadIntent,
        canEditLinkedPost,
      }) || (memberOnlyUpload && (
        parsedPayload.data.visibility !== "private" ||
        !hasValidUploadIntent
      ))) {
        return res.status(403).json({ error: "Object ownership does not permit this operation" });
      }

      await objectStorageService.trySetObjectEntityAclPolicy(objectPath, {
        // Never replace an established owner during an ACL update.
        owner: existingPolicy?.owner || userId,
        visibility: memberOnlyUpload ? "private" : parsedPayload.data.visibility,
        aclRules: existingPolicy?.aclRules,
      });

      res.status(200).json({
        objectPath,
      });
    } catch (error) {
      if (error instanceof InvalidObjectPathError) {
        return res.status(400).json({ error: "Invalid managed object path" });
      }
      if (error instanceof ObjectNotFoundError) {
        return res.status(404).json({ error: "Object not found" });
      }
      if (error instanceof ObjectOwnershipError) {
        return res.status(403).json({ error: "Object ownership does not permit this operation" });
      }
      emitOperationalEvent("storage.failure", "error", {
        correlationId: getCorrelationId(req),
        operation: "set_acl",
        errorType: error instanceof Error ? error.name : "UnknownError",
        result: "failed",
      });
      res.status(500).json({ error: "Internal server error" });
    }
    },
  );

  // Endpoint for serving uploaded objects. Every object must have an ACL;
  // resource objects also inherit the post's published visibility policy.
  app.get("/objects{/*objectPath}", optionalAuthenticateToken, async (req, res) => {
    const objectStorageService = new ObjectStorageService();
    try {
      const objectPath = objectStorageService.normalizeObjectEntityPath(req.path);
      const objectFile = await objectStorageService.getObjectEntityFile(objectPath);
      const aclPolicy = await objectStorageService.getObjectEntityAclPolicy(objectFile);
      if (!aclPolicy) {
        return res.sendStatus(403);
      }

      const objectAclAllowed = req.user?.role === "admin" ||
        await objectStorageService.canAccessObjectEntity({
          userId: req.user?.id,
          objectFile,
        });
      const linkedPost = await storage.getPostByObjectPath(objectPath);
      let publicCache = aclPolicy.visibility === "public";

      let allowed = objectAclAllowed;
      if (linkedPost) {
        // An authenticated caller may need editor access to the resource
        // object; the storage context still derives administrator status and
        // post types from the current account and ACL.
        const postAccess = await storage.getPostAccessContext(
          req.user?.id,
          Boolean(req.user?.id),
        );
        const postAllowed = canReadPost(linkedPost, postAccess);
        const postIsPublic = canReadPost(linkedPost, publicPostAccess);

        // A private resource object is granted through the post policy, but
        // public resources still require an explicitly public object ACL.
        allowed = postAllowed && (!postIsPublic || aclPolicy.visibility === "public");
        // A public ACL is still authorization-dependent while the linked post
        // is not currently public (for example, a draft or member-only post).
        publicCache = publicCache && postIsPublic;
      }

      if (!allowed) {
        return res.sendStatus(403);
      }

      await objectStorageService.downloadObject(objectFile, res, 3600, {
        publicCache,
        correlationId: getCorrelationId(req),
      });
    } catch (error) {
      if (error instanceof InvalidObjectPathError) {
        return res.sendStatus(404);
      }
      emitOperationalEvent("storage.failure", "error", {
        correlationId: getCorrelationId(req),
        operation: "serve",
        errorType: error instanceof Error ? error.name : "UnknownError",
        result: "failed",
      });
      if (error instanceof ObjectNotFoundError) {
        return res.sendStatus(404);
      }
      return res.sendStatus(500);
    }
  });

  const httpServer = createServer(app);
  return httpServer;
}

function csrfTokensMatch(req: Request): boolean {
  const cookieToken = getCsrfToken(req);
  const requestToken = req.get(CSRF_HEADER);
  return Boolean(cookieToken && requestToken && cookieToken === requestToken);
}

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Cookie authentication is protected by both origin checks and a
 * synchronizer-token-style double submit check. The CSRF cookie is readable
 * by the application; the account session cookie is not.
 */
export function csrfProtection(req: Request, res: Response, next: NextFunction) {
  if (!STATE_CHANGING_METHODS.has(req.method)) return next();
  if (!hasSameOrigin(req)) {
    emitOperationalEvent("auth.failure", "warn", {
      correlationId: getCorrelationId(req),
      operation: "csrf",
      reason: "origin_mismatch",
    });
    return res.status(403).json({ message: "Cross-origin request rejected" });
  }

  // Login, registration, and public inquiry submission do not have an account
  // session yet. A stale session cookie may still be present when a user tries
  // to sign in again, so session-establishing endpoints must not be blocked by
  // that cookie. Origin validation still prevents cross-site state changes.
  if (
    getSessionToken(req)
    && !CSRF_SESSION_ESTABLISHING_PATHS.has(req.path)
    && !csrfTokensMatch(req)
  ) {
    emitOperationalEvent("auth.failure", "warn", {
      correlationId: getCorrelationId(req),
      operation: "csrf",
      reason: "token_mismatch",
    });
    return res.status(403).json({ message: "CSRF validation failed" });
  }
  next();
}

function requestOrigin(req: Request): string {
  const forwardedProto = req.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const forwardedHost = req.get("x-forwarded-host")?.split(",")[0]?.trim();
  return `${forwardedProto || req.protocol}://${forwardedHost || req.get("host")}`;
}

function hasSameOrigin(req: Request): boolean {
  const sameOriginFetch = req.get("sec-fetch-site") === "same-origin";
  const origin = req.get("origin");
  if (origin) return origin === requestOrigin(req) || sameOriginFetch;

  const referer = req.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === requestOrigin(req) || sameOriginFetch;
    } catch {
      return sameOriginFetch;
    }
  }

  // Replit's preview proxy can rewrite the externally visible host while the
  // browser still marks a relative fetch as same-origin. Fetch Metadata is a
  // browser-controlled signal and preserves the CSRF boundary in that case.
  return sameOriginFetch;
}
