import type { Express, Request, Response, NextFunction } from "express";
import { createServer, type Server } from "http";
import { randomBytes } from "node:crypto";
import { canReadPost, publicPostAccess } from "./postAccess";
import {
  insertUserSchema,
  insertMemberSchema,
  type User,
} from "@shared/schema";
import jwt from "jsonwebtoken";
import { z } from "zod";
import "./types";
import {
  InvalidObjectPathError,
  ObjectOwnershipError,
  ObjectStorageService,
  ObjectNotFoundError,
  canMutateObjectAcl,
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
  EventRegistrationError,
  UserDeletionError,
  storage,
  type AccountRole,
} from "./storage";
import postsRouter from "./routes/posts";
import { registerMemberServiceRoutes } from "./routes/memberService";
import { registerInquiryRoutes } from "./routes/inquiries";
import { registerMemberRoutes } from "./routes/members";
import { registerPolicyRoutes } from "./routes/policies";
import { registerOrganizationRoutes } from "./routes/organizations";
import { registerPartnerRoutes } from "./routes/partners";
import { registerSurveyRoutes } from "./routes/surveys";
import { getPostPermissionKey } from "./postPermissions";
import {
  registrationConsentSchema,
} from "@shared/policies";
import {
  getCurrentMemberCodeOfConduct,
  getMemberCodeOfConductVersion,
  ensureMemberCodeOfConductPage,
  StaleMemberCodeOfConductConsentError,
} from "./memberCodeOfConduct";
import {
  ensurePrivacyPolicyPage,
  getCurrentPrivacyPolicy,
  StalePrivacyPolicyConsentError,
} from "./privacyPolicy";
import {
  clearAuthSessionCookie,
  ensureCsrfCookie,
  getCsrfToken,
  getSessionToken,
  getTokenSessionVersion,
  isUniqueViolation,
  issueAuthToken,
  setAuthSessionCookie,
  normalizedEmailSchema,
  passwordSchema,
  toSafeUser,
  verifyAuthToken,
} from "./auth";
import { emitOperationalEvent, getCorrelationId } from "./telemetry";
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
const JWT_SECRET = process.env.SESSION_SECRET;
if (!JWT_SECRET) {
  throw new Error('SECURITY ERROR: SESSION_SECRET environment variable must be set');
}

const paginatedCollectionQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(50),
}).strict();

const userQuerySchema = paginatedCollectionQuerySchema.extend({
  search: z.string().trim().max(100).optional(),
  role: z.enum(["admin", "operator", "user"]).optional(),
  isActive: z.enum(["true", "false"]).optional(),
}).strict();

const passwordResetSchema = z.object({
  password: passwordSchema,
}).strict();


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

export function requireAdminOrPermission(permission: string) {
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

export function requireAdminOrOperatorPermission(permission: string) {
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

export function requireAdminOrOperatorAnyPermission(...permissionKeys: string[]) {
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

  registerPolicyRoutes(app);

  registerMemberServiceRoutes(app);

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

  registerSurveyRoutes(app);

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

  registerMemberRoutes(app);

  // User registrations (used by Dashboard)
  app.get("/api/user/registrations", authenticateToken, async (req, res) => {
    try {
      const registrations = await storage.getUserRegistrations(req.user!.id);
      res.json(registrations);
    } catch (error) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  registerInquiryRoutes(app);

  registerPartnerRoutes(app);

  registerOrganizationRoutes(app);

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
    // Responses depend on the caller's session and ownership; never share them.
    res.set({ "Cache-Control": "private, no-store", Vary: "Cookie" });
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
        return denyObjectRead(req, res);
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
        return denyObjectRead(req, res);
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

// A denial for a credentialed caller depends on that caller's session, so
// shared caches must not store it.
function denyObjectRead(req: Request, res: Response) {
  if (req.user) {
    res.set({ "Cache-Control": "private, no-store", Vary: "Cookie" });
  }
  return res.sendStatus(403);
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
