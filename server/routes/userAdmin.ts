import type { Express, Request, Response } from "express";
import { z } from "zod";
import {
  AuthorizationStateError,
  UserDeletionError,
  storage,
  type AccountRole,
} from "../storage";
import {
  clearAuthSessionCookie,
  isUniqueViolation,
  normalizedEmailSchema,
  passwordSchema,
  toSafeUser,
} from "../auth";
import { getUserMembershipInfo, getUserMembershipInfoBatch } from "../permissions";
import { getMemberCodeOfConductVersion } from "../memberCodeOfConduct";
import { emitOperationalEvent, getCorrelationId } from "../telemetry";
import {
  authenticateToken,
  requireAdmin,
} from "../routes";
import "../types";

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

export function registerUserAdminRoutes(app: Express): void {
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
}
