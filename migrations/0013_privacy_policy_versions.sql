CREATE TABLE IF NOT EXISTS "privacy_policy_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "sequence" integer NOT NULL,
  "version" text NOT NULL,
  "effective_date" text NOT NULL,
  "title" text NOT NULL,
  "content" text NOT NULL,
  "published_by" uuid,
  "published_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "privacy_policy_versions_published_by_users_id_fk"
    FOREIGN KEY ("published_by") REFERENCES "public"."users"("id")
    ON DELETE set null ON UPDATE no action,
  CONSTRAINT "privacy_policy_versions_sequence_positive_check"
    CHECK ("sequence" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "privacy_policy_versions_sequence_unique"
  ON "privacy_policy_versions" USING btree ("sequence");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "privacy_policy_versions_version_unique"
  ON "privacy_policy_versions" USING btree ("version");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "privacy_policy_versions_published_at_idx"
  ON "privacy_policy_versions" USING btree ("published_at" DESC NULLS LAST);