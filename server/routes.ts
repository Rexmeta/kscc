import type { Express, Request, Response, NextFunction } from "express";
import { createServer, type Server } from "http";
import jwt from "jsonwebtoken";
import "./types";
import {
  hasPermission,
  hasAnyPermission,
  requirePermission,
  requireAnyPermission,
} from "./permissions";
import {
  storage,
} from "./storage";
import postsRouter from "./routes/posts";
import { registerAuthRoutes } from "./routes/auth";
import { registerUserAdminRoutes } from "./routes/userAdmin";
import { registerUploadRoutes } from "./routes/uploads";
import { registerMemberServiceRoutes } from "./routes/memberService";
import { registerInquiryRoutes } from "./routes/inquiries";
import { registerMemberRoutes } from "./routes/members";
import { registerPolicyRoutes } from "./routes/policies";
import { registerOrganizationRoutes } from "./routes/organizations";
import { registerPartnerRoutes } from "./routes/partners";
import { registerSurveyRoutes } from "./routes/surveys";
import {
  ensureMemberCodeOfConductPage,
} from "./memberCodeOfConduct";
import {
  ensurePrivacyPolicyPage,
} from "./privacyPolicy";
import {
  clearAuthSessionCookie,
  ensureCsrfCookie,
  getCsrfToken,
  getSessionToken,
  getTokenSessionVersion,
  verifyAuthToken,
} from "./auth";
import { emitOperationalEvent, getCorrelationId } from "./telemetry";
const JWT_SECRET = process.env.SESSION_SECRET;
if (!JWT_SECRET) {
  throw new Error('SECURITY ERROR: SESSION_SECRET environment variable must be set');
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

  registerAuthRoutes(app);
  registerSurveyRoutes(app);

  registerUserAdminRoutes(app);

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

  registerUploadRoutes(app);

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
