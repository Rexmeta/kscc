import type { Express } from "express";
import { z } from "zod";
import { isUniqueViolation } from "../auth";
import {
  getCurrentMemberCodeOfConduct,
  getMemberCodeOfConductVersion,
  listMemberCodeOfConductVersions,
  publishMemberCodeOfConduct,
} from "../memberCodeOfConduct";
import {
  getCurrentPrivacyPolicy,
  getPrivacyPolicyVersion,
  InvalidPrivacyPolicyPublicationError,
  listPrivacyPolicyVersions,
  publishPrivacyPolicy,
} from "../privacyPolicy";
import {
  authenticateToken,
  requireAdminOrAnyPermission,
  requireAdminOrPermission,
} from "../routes";
import "../types";

export function registerPolicyRoutes(app: Express): void {
  app.get("/api/policies/privacy", async (_req, res) => {
    try {
      const policy = await getCurrentPrivacyPolicy();
      if (!policy) return res.status(404).json({ message: "게시된 개인정보처리방침이 없습니다." });
      res.set("Cache-Control", "no-store");
      return res.json({
        version: policy.version,
        effectiveDate: policy.effectiveDate,
        title: policy.title,
        content: policy.content,
        contentEn: policy.contentEn,
        contentZh: policy.contentZh,
        publishedAt: policy.publishedAt.toISOString(),
      });
    } catch {
      return res.status(500).json({ message: "개인정보처리방침을 불러오지 못했습니다." });
    }
  });

  app.get(
    "/api/admin/policies/privacy/versions",
    authenticateToken,
    requireAdminOrPermission("page.read"),
    async (_req, res) => {
      try {
        return res.json({ versions: await listPrivacyPolicyVersions() });
      } catch {
        return res.status(500).json({ message: "개인정보처리방침 버전 이력을 불러오지 못했습니다." });
      }
    },
  );

  app.get(
    "/api/admin/policies/privacy/versions/:version",
    authenticateToken,
    requireAdminOrAnyPermission("page.read", "consent.read"),
    async (req, res) => {
      const version = z.string().trim().min(1).max(100).safeParse(req.params.version);
      if (!version.success) {
        return res.status(400).json({ message: "올바른 개인정보처리방침 버전을 입력해주세요." });
      }
      try {
        const policy = await getPrivacyPolicyVersion(version.data);
        if (!policy) return res.status(404).json({ message: "개인정보처리방침 버전을 찾을 수 없습니다." });
        return res.json({
          version: policy.version,
          effectiveDate: policy.effectiveDate,
          title: policy.title,
          content: policy.content,
          contentEn: policy.contentEn,
          contentZh: policy.contentZh,
          publishedAt: policy.publishedAt.toISOString(),
          publishedByName: policy.publishedByName || "알 수 없음",
        });
      } catch {
        return res.status(500).json({ message: "개인정보처리방침 버전을 불러오지 못했습니다." });
      }
    },
  );

  app.post(
    "/api/admin/policies/privacy/publish",
    authenticateToken,
    requireAdminOrPermission("page.update"),
    async (req, res) => {
      const body = z.object({
        version: z.string().trim().min(1).max(100),
        effectiveDate: z.string().trim().min(1).max(200),
        content: z.string().min(1).max(100_000).refine((value) => value.trim().length > 0),
        contentEn: z.string().max(100_000).nullable().optional(),
        contentZh: z.string().max(100_000).nullable().optional(),
      }).strict().safeParse(req.body);
      if (!body.success) {
        return res.status(400).json({ message: "문안, 시행일, 버전을 확인해주세요." });
      }
      try {
        const published = await publishPrivacyPolicy(body.data, req.user!.id);
        return res.json({
          version: published.version,
          effectiveDate: published.effectiveDate,
          publishedAt: published.publishedAt.toISOString(),
        });
      } catch (error) {
        if (error instanceof InvalidPrivacyPolicyPublicationError) {
          return res.status(400).json({ message: error.message });
        }
        if (isUniqueViolation(error)) {
          return res.status(409).json({ message: "이미 사용 중인 정책 버전입니다. 새 버전을 입력해주세요." });
        }
        return res.status(500).json({ message: "개인정보처리방침 게시에 실패했습니다." });
      }
    },
  );

  app.get("/api/policies/member-code-of-conduct", async (_req, res) => {
    try {
      const policy = await getCurrentMemberCodeOfConduct();
      if (!policy) return res.status(404).json({ message: "게시된 회원 행동강령이 없습니다." });
      res.set("Cache-Control", "no-store");
      return res.json({
        version: policy.version,
        title: policy.title,
        content: policy.content,
        contentEn: policy.contentEn,
        contentZh: policy.contentZh,
        publishedAt: policy.publishedAt.toISOString(),
      });
    } catch {
      return res.status(500).json({ message: "회원 행동강령을 불러오지 못했습니다." });
    }
  });

  app.get(
    "/api/admin/policies/member-code-of-conduct/versions",
    authenticateToken,
    requireAdminOrPermission("page.read"),
    async (_req, res) => {
      try {
        return res.json({ versions: await listMemberCodeOfConductVersions() });
      } catch {
        return res.status(500).json({ message: "회원 행동강령 버전 이력을 불러오지 못했습니다." });
      }
    },
  );

  app.get(
    "/api/admin/policies/member-code-of-conduct/versions/:version",
    authenticateToken,
    requireAdminOrPermission("page.read"),
    async (req, res) => {
      const parsedVersion = z.coerce.number().int().positive().safeParse(req.params.version);
      if (!parsedVersion.success) {
        return res.status(400).json({ message: "올바르지 않은 행동강령 버전입니다." });
      }
      try {
        const version = await getMemberCodeOfConductVersion(parsedVersion.data);
        if (!version) return res.status(404).json({ message: "행동강령 버전을 찾을 수 없습니다." });
        return res.json({
          version: version.version,
          title: version.title,
          content: version.content,
          contentEn: version.contentEn,
          contentZh: version.contentZh,
          publishedAt: version.publishedAt.toISOString(),
          publishedByName: version.publishedByName || "알 수 없음",
        });
      } catch {
        return res.status(500).json({ message: "행동강령 버전을 불러오지 못했습니다." });
      }
    },
  );

  app.post(
    "/api/admin/policies/member-code-of-conduct/publish",
    authenticateToken,
    requireAdminOrPermission("member_code_of_conduct.publish"),
    async (req, res) => {
      const body = z.object({
        content: z.string().min(1).max(100_000).refine((value) => value.trim().length > 0),
        contentEn: z.string().max(100_000).nullable().optional(),
        contentZh: z.string().max(100_000).nullable().optional(),
      }).strict().safeParse(req.body);
      if (!body.success) {
        return res.status(400).json({ message: "행동강령 전문을 확인해주세요." });
      }
      try {
        const published = await publishMemberCodeOfConduct(
          body.data.content,
          req.user!.id,
          body.data.contentEn,
          body.data.contentZh,
        );
        return res.json({
          version: published.version,
          title: published.title,
          publishedAt: published.publishedAt.toISOString(),
        });
      } catch {
        return res.status(500).json({ message: "행동강령 게시에 실패했습니다." });
      }
    },
  );
}
