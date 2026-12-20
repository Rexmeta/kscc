import type { Express, Request, Response } from "express";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { insertMemberSchema, insertUserSchema, type User } from "@shared/schema";
import { registrationConsentSchema } from "@shared/policies";
import {
  AccountClosureError,
  EventRegistrationError,
  storage,
} from "../storage";
import {
  getUserMembershipInfo,
  getUserPermissions,
} from "../permissions";
import {
  getCurrentMemberCodeOfConduct,
  StaleMemberCodeOfConductConsentError,
} from "../memberCodeOfConduct";
import {
  getCurrentPrivacyPolicy,
  StalePrivacyPolicyConsentError,
} from "../privacyPolicy";
import {
  clearAuthSessionCookie,
  isUniqueViolation,
  issueAuthToken,
  setAuthSessionCookie,
  normalizedEmailSchema,
  passwordSchema,
  toSafeUser,
} from "../auth";
import { emitOperationalEvent, getCorrelationId } from "../telemetry";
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
} from "../wechatOAuth";
import {
  authenticateToken,
} from "../routes";
import "../types";

const JWT_SECRET = process.env.SESSION_SECRET;

export function registerAuthRoutes(app: Express): void {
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
}
