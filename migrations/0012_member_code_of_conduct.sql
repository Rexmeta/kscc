ALTER TABLE "consent_evidence"
  DROP CONSTRAINT IF EXISTS "consent_evidence_purpose_subject_check";
--> statement-breakpoint
ALTER TABLE "consent_evidence"
  ADD CONSTRAINT "consent_evidence_account_policy_purpose_check" CHECK (
    (
      "purpose" IN (
        'account_terms',
        'account_privacy',
        'account_code_of_conduct',
        'account_code_of_conduct_procedure'
      )
      AND "user_id" IS NOT NULL
      AND "inquiry_id" IS NULL
    )
    OR (
      "purpose" = 'inquiry_privacy'
      AND "user_id" IS NULL
      AND "inquiry_id" IS NOT NULL
    )
  );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "member_code_of_conduct_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "version" integer NOT NULL,
  "title" text NOT NULL,
  "content" text NOT NULL,
  "published_by" uuid,
  "published_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "member_code_of_conduct_versions_published_by_users_id_fk"
    FOREIGN KEY ("published_by") REFERENCES "public"."users"("id")
    ON DELETE set null ON UPDATE no action,
  CONSTRAINT "member_code_of_conduct_versions_version_positive_check"
    CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "member_code_of_conduct_versions_version_unique"
  ON "member_code_of_conduct_versions" USING btree ("version");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "member_code_of_conduct_versions_published_at_idx"
  ON "member_code_of_conduct_versions" USING btree ("published_at" DESC NULLS LAST);