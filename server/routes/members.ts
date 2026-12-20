import type { Express } from "express";
import { z } from "zod";
import { storage } from "../storage";
import { memberAdminSchema, memberProfileSchema } from "@shared/schema";
import { ObjectStorageService } from "../objectStorage";
import { emitOperationalEvent, getCorrelationId } from "../telemetry";
import { toAdminMember, toOwnMember, toPublicMember } from "../dtos";
import {
  authenticateToken,
  optionalAuthenticateToken,
  requireAdminOrPermission,
} from "../routes";
import "../types";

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

export function registerMemberRoutes(app: Express): void {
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
}
