import type { Express } from "express";
import { z } from "zod";
import {
  insertPartnerSchema,
  partnerUrlSchema,
  updatePartnerSchema,
} from "@shared/schema";
import { storage } from "../storage";
import { hasPermission } from "../permissions";
import { emitOperationalEvent, getCorrelationId } from "../telemetry";
import {
  authenticateToken,
  optionalAuthenticateToken,
  requireAdminOrPermission,
} from "../routes";
import "../types";

const partnerQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(50),
  admin: z.enum(["true", "false"]).optional(),
  search: z.string().trim().max(100).optional(),
  category: z.enum(["sponsor", "partner", "government"]).optional(),
  isActive: z.enum(["true", "false"]).optional(),
}).strict();

const partnerIdSchema = z.string().uuid();

export function registerPartnerRoutes(app: Express): void {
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
}
