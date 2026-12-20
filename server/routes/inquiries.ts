import type { Express } from "express";
import { z } from "zod";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import {
  DuplicateInquiryError,
  storage,
} from "../storage";
import {
  insertInquiryReplySchema,
  insertInquirySchema,
  inquiryCategorySchema,
  inquiryStatusSchema,
} from "@shared/schema";
import { inquiryConsentSchema } from "@shared/policies";
import { getCurrentPrivacyPolicy, StalePrivacyPolicyConsentError } from "../privacyPolicy";
import { emailService } from "../email";
import { emitOperationalEvent, getCorrelationId } from "../telemetry";
import {
  authenticateToken,
  requireAdmin,
  requireAdminOrPermission,
} from "../routes";
import "../types";

const inquiryQuerySchema = z.object({
  status: inquiryStatusSchema.optional(),
  category: inquiryCategorySchema.optional(),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();


const inquiryIdSchema = z.string().uuid();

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

export function registerInquiryRoutes(app: Express): void {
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
}
