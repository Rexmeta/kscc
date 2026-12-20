import type { Express, Request } from "express";
import { z } from "zod";
import { hasPermission } from "../permissions";
import { emitOperationalEvent, getCorrelationId } from "../telemetry";
import { getMemberServiceFlags, isMemberServiceDirectoryEnabled } from "../memberServiceFlags";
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
} from "../memberServiceDirectory";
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
} from "../memberServiceConnections";
import {
  authenticateToken,
  optionalAuthenticateToken,
  requireAdmin,
  requireAdminOrOperatorPermission,
  requireAdminOrOperatorAnyPermission,
} from "../routes";
import "../types";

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

export function registerMemberServiceRoutes(app: Express): void {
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
}
