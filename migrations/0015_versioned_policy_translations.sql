ALTER TABLE "privacy_policy_versions"
  ADD COLUMN IF NOT EXISTS "content_en" text,
  ADD COLUMN IF NOT EXISTS "content_zh" text;
--> statement-breakpoint
ALTER TABLE "member_code_of_conduct_versions"
  ADD COLUMN IF NOT EXISTS "content_en" text,
  ADD COLUMN IF NOT EXISTS "content_zh" text;
