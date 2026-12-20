import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import { storage } from "../storage";
import { canReadPost, publicPostAccess } from "../postAccess";
import { getPostPermissionKey } from "../postPermissions";
import { hasAnyPermission, hasPermission } from "../permissions";
import { emitOperationalEvent, getCorrelationId } from "../telemetry";
import {
  InvalidObjectPathError,
  ObjectNotFoundError,
  ObjectOwnershipError,
  ObjectStorageService,
  canMutateObjectAcl,
} from "../objectStorage";
import {
  authenticateToken,
  optionalAuthenticateToken,
} from "../routes";
import "../types";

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

// A denial for a credentialed caller depends on that caller's session, so
// shared caches must not store it.
function denyObjectRead(req: Request, res: Response) {
  if (req.user) {
    res.set({ "Cache-Control": "private, no-store", Vary: "Cookie" });
  }
  return res.sendStatus(403);
}

export function registerUploadRoutes(app: Express): void {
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
}
