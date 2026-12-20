import type { Express } from "express";
import { z } from "zod";
import { insertOrganizationMemberSchema } from "@shared/schema";
import {
  isExecutiveManagementCategory,
  ORGANIZATION_CATEGORY_ORDER,
  organizationCategorySchema,
} from "@shared/organization";
import { storage } from "../storage";
import { hasPermission } from "../permissions";
import {
  authenticateToken,
  optionalAuthenticateToken,
  requireAdmin,
  requireAdminOrOperatorPermission,
} from "../routes";
import "../types";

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
const organizationMemberReorderSchema = z.object({
  category: organizationCategorySchema,
  memberIds: z.array(z.string().uuid()).min(1).max(200),
}).strict().refine(
  (data) => new Set(data.memberIds).size === data.memberIds.length,
  { message: "Duplicate organization member ids are not allowed" },
);

export function registerOrganizationRoutes(app: Express): void {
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
}
