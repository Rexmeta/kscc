ALTER TABLE "privacy_policy_versions"
  DROP CONSTRAINT IF EXISTS "privacy_policy_versions_sequence_positive_check";
--> statement-breakpoint
ALTER TABLE "privacy_policy_versions"
  ADD CONSTRAINT "privacy_policy_versions_sequence_positive_check"
  CHECK ("sequence" >= 0);