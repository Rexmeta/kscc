import type { Express } from "express";
import { z } from "zod";
import { surveySettingsSchema } from "@shared/schema";
import { isSurveyVisible } from "@shared/survey";
import { storage } from "../storage";
import { emitOperationalEvent, getCorrelationId } from "../telemetry";
import {
  authenticateToken,
  optionalAuthenticateToken,
  requireAdminOrPermission,
} from "../routes";
import "../types";

const paginatedCollectionQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(50),
}).strict();

const surveyQuerySchema = paginatedCollectionQuerySchema.extend({
  search: z.string().trim().max(100).optional(),
  status: z.enum(["inactive", "upcoming", "active", "ended"]).optional(),
}).strict();

const surveyHistoryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  surveyId: z.string().trim().min(1).max(100).optional(),
  snapshotVersion: z.coerce.number().int().min(1).optional(),
}).strict();
const surveyIdSchema = z.string().trim().min(1).max(100);

export function registerSurveyRoutes(app: Express): void {
  const toPublicSurvey = (
    settings: import("@shared/schema").SurveySettings,
    includeExternalUrl = true,
  ) => ({
    id: settings.id,
    title: settings.title,
    description: settings.description,
    isActive: true,
    ...(includeExternalUrl && settings.externalUrl ? { externalUrl: settings.externalUrl } : {}),
    ...(settings.startsAt ? { startsAt: settings.startsAt } : {}),
    ...(settings.endsAt ? { endsAt: settings.endsAt } : {}),
  });

  app.get("/api/survey", authenticateToken, async (_req, res) => {
    try {
      const now = new Date();
      const surveys = await storage.getActiveSurveySettings(now);
      res.json(surveys
        .filter((settings) => settings.externalUrl && isSurveyVisible(settings, now))
        .map((settings) => toPublicSurvey(settings)));
    } catch (error) {
      emitOperationalEvent("survey.operation", "error", {
        correlationId: getCorrelationId(_req),
        operation: "read",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // Plural alias makes the collection contract explicit while retaining the
  // original endpoint path for existing authenticated clients.
  app.get("/api/surveys", optionalAuthenticateToken, async (req, res) => {
    try {
      const now = new Date();
      const surveys = await storage.getActiveSurveySettings(now);
      res.json(surveys
        .filter((settings) => settings.externalUrl && isSurveyVisible(settings, now))
        .map((settings) => toPublicSurvey(settings, Boolean(req.user))));
    } catch (error) {
      emitOperationalEvent("survey.operation", "error", {
        correlationId: getCorrelationId(req),
        operation: "read",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get(["/api/admin/survey", "/api/admin/surveys"], authenticateToken, requireAdminOrPermission("survey.manage"), async (_req, res) => {
    try {
      const { page, limit, search, status } = surveyQuerySchema.parse(_req.query);
      const result = await storage.getSurveySettingsList({
        limit,
        offset: (page - 1) * limit,
        search,
        status,
      });
      res.json({
        surveys: result.surveys,
        total: result.total,
        page,
        totalPages: Math.ceil(result.total / limit),
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      emitOperationalEvent("survey.operation", "error", {
        correlationId: getCorrelationId(_req),
        operation: "admin_read",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.put("/api/admin/survey", authenticateToken, requireAdminOrPermission("survey.manage"), async (req, res) => {
    try {
      const settings = surveySettingsSchema.parse({ displayOrder: 0, ...req.body });
      const savedSettings = await storage.upsertSurveySettings(settings, req.user!.id);
      const history = await storage.getSurveySettingsHistory({ surveySettingsId: savedSettings.id, limit: 1 });
      res.json({
        ...savedSettings,
        historySnapshotVersion: history.snapshotVersion,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      emitOperationalEvent("survey.operation", "error", {
        correlationId: getCorrelationId(req),
        operation: "update",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post(["/api/admin/survey", "/api/admin/surveys"], authenticateToken, requireAdminOrPermission("survey.manage"), async (req, res) => {
    try {
      const settings = surveySettingsSchema.parse({ displayOrder: 0, ...req.body });
      const created = await storage.createSurveySettings(settings, req.user!.id);
      const history = await storage.getSurveySettingsHistory({
        surveySettingsId: created.id,
        limit: 1,
      });
      res.status(201).json({ ...created, historySnapshotVersion: history.snapshotVersion });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      emitOperationalEvent("survey.operation", "error", {
        correlationId: getCorrelationId(req),
        operation: "create",
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.put(
    ["/api/admin/survey/:surveyId", "/api/admin/surveys/:surveyId"],
    authenticateToken,
    requireAdminOrPermission("survey.manage"),
    async (req, res) => {
      try {
        const surveyId = surveyIdSchema.parse(req.params.surveyId);
        const settings = surveySettingsSchema.parse({ displayOrder: 0, ...req.body });
        const updated = await storage.updateSurveySettings(surveyId, settings, req.user!.id);
        if (!updated) return res.status(404).json({ message: "Survey not found" });
        const history = await storage.getSurveySettingsHistory({
          surveySettingsId: updated.id,
          limit: 1,
        });
        res.json({ ...updated, historySnapshotVersion: history.snapshotVersion });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: error.issues[0].message });
        }
        emitOperationalEvent("survey.operation", "error", {
          correlationId: getCorrelationId(req),
          operation: "update",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        res.status(500).json({ message: "Internal server error" });
      }
    },
  );

  app.delete(
    ["/api/admin/survey/:surveyId", "/api/admin/surveys/:surveyId"],
    authenticateToken,
    requireAdminOrPermission("survey.manage"),
    async (req, res) => {
      try {
        const surveyId = surveyIdSchema.parse(req.params.surveyId);
        const deactivated = await storage.deactivateSurveySettings(surveyId, req.user!.id);
        if (!deactivated) return res.status(404).json({ message: "Survey not found" });
        res.json(deactivated);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: error.issues[0].message });
        }
        emitOperationalEvent("survey.operation", "error", {
          correlationId: getCorrelationId(req),
          operation: "deactivate",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        res.status(500).json({ message: "Internal server error" });
      }
    },
  );

  app.get(
    ["/api/admin/survey/history", "/api/admin/surveys/history"],
    authenticateToken,
    requireAdminOrPermission("survey.manage"),
    async (req, res) => {
      try {
        const { page, limit, surveyId, snapshotVersion } = surveyHistoryQuerySchema.parse(req.query);
        const surveySettingsId = surveyIdSchema.parse(surveyId || "default");
        const result = await storage.getSurveySettingsHistory({
          surveySettingsId,
          limit,
          offset: (page - 1) * limit,
          snapshotVersion,
        });
        res.json({
          ...result,
          page,
          totalPages: Math.ceil(result.total / limit),
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return res.status(400).json({ message: error.issues[0].message });
        }
        emitOperationalEvent("survey.operation", "error", {
          correlationId: getCorrelationId(req),
          operation: "history_read",
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        res.status(500).json({ message: "Internal server error" });
      }
    },
  );
}
