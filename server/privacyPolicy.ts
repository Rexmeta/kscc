import { readFileSync } from "node:fs";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  postTranslationHistory,
  postTranslations,
  posts,
  privacyPolicyVersions,
  users,
} from "@shared/schema";
import {
  INITIAL_PRIVACY_POLICY_EFFECTIVE_DATE,
  INITIAL_PRIVACY_POLICY_VERSION,
  LEGACY_PRIVACY_POLICY_CONTENT,
  LEGACY_PRIVACY_POLICY_EFFECTIVE_DATE,
  LEGACY_PRIVACY_POLICY_VERSION,
  PRIVACY_POLICY_LOCK,
  PRIVACY_POLICY_SLUG,
  PRIVACY_POLICY_TITLE,
  parsePrivacyPolicyMetadata,
} from "@shared/privacyPolicy";
import {
  INITIAL_PRIVACY_POLICY_CONTENT_EN,
  INITIAL_PRIVACY_POLICY_CONTENT_ZH,
} from "@shared/privacyPolicyTranslations";
import { db } from "./db";

const initialPrivacyPolicyContent = readFileSync(
  new URL(
    "../attached_assets/Pasted-KSCC-KR-Replit-KSCC-KR-KSCC-https--1790940448154_1790940448161.txt",
    import.meta.url,
  ),
  "utf8",
);

export class StalePrivacyPolicyConsentError extends Error {
  constructor() {
    super("The privacy policy changed after consent was collected.");
    this.name = "StalePrivacyPolicyConsentError";
  }
}

export class InvalidPrivacyPolicyPublicationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidPrivacyPolicyPublicationError";
  }
}

export interface PrivacyPolicyPublicationInput {
  version: string;
  effectiveDate: string;
  content: string;
  contentEn?: string | null;
  contentZh?: string | null;
}

function normalizePolicyTranslation(value: string | null | undefined) {
  return value?.trim() ? value : null;
}

export async function ensurePrivacyPolicyPage() {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${PRIVACY_POLICY_LOCK}))`);

    let [post] = await tx
      .select()
      .from(posts)
      .where(eq(posts.slug, PRIVACY_POLICY_SLUG))
      .limit(1)
      .for("update");

    if (post && post.postType !== "page") {
      throw new Error("The reserved privacy policy slug belongs to a non-page post.");
    }
    if (!post) {
      [post] = await tx
        .insert(posts)
        .values({
          postType: "page",
          status: "draft",
          visibility: "public",
          slug: PRIVACY_POLICY_SLUG,
          primaryLocale: "ko",
        })
        .onConflictDoNothing({ target: posts.slug })
        .returning();
      if (!post) {
        [post] = await tx
          .select()
          .from(posts)
          .where(eq(posts.slug, PRIVACY_POLICY_SLUG))
          .limit(1)
          .for("update");
      }
    }
    if (!post) throw new Error("Unable to create the privacy policy page.");

    if (post.status !== "draft") {
      [post] = await tx
        .update(posts)
        .set({ status: "draft", publishedAt: null, updatedAt: new Date() })
        .where(eq(posts.id, post.id))
        .returning();
    }

    let [translation] = await tx
      .select()
      .from(postTranslations)
      .where(and(
        eq(postTranslations.postId, post.id),
        eq(postTranslations.locale, "ko"),
      ))
      .limit(1)
      .for("update");

    const [latestVersion] = await tx
      .select()
      .from(privacyPolicyVersions)
      .orderBy(desc(privacyPolicyVersions.sequence))
      .limit(1);

    if (!translation) {
      const content = latestVersion?.content ?? initialPrivacyPolicyContent;
      [translation] = await tx
        .insert(postTranslations)
        .values({
          postId: post.id,
          locale: "ko",
          title: latestVersion?.title ?? PRIVACY_POLICY_TITLE,
          subtitle: null,
          excerpt: "KSCC.KR 개인정보 처리방침 한국어 원문",
          content,
        })
        .returning();
    }

    if (!latestVersion) {
      const metadata = parsePrivacyPolicyMetadata(initialPrivacyPolicyContent);
      if (
        translation.content !== initialPrivacyPolicyContent ||
        metadata?.version !== INITIAL_PRIVACY_POLICY_VERSION ||
        metadata?.effectiveDate !== INITIAL_PRIVACY_POLICY_EFFECTIVE_DATE
      ) {
        throw new Error("The initial privacy policy does not match the supplied source document.");
      }
      await tx.insert(privacyPolicyVersions).values({
        sequence: 2,
        version: INITIAL_PRIVACY_POLICY_VERSION,
        effectiveDate: INITIAL_PRIVACY_POLICY_EFFECTIVE_DATE,
        title: PRIVACY_POLICY_TITLE,
        content: initialPrivacyPolicyContent,
        contentEn: INITIAL_PRIVACY_POLICY_CONTENT_EN,
        contentZh: INITIAL_PRIVACY_POLICY_CONTENT_ZH,
      });
    } else if (
      latestVersion.content !== translation.content ||
      latestVersion.title !== translation.title
    ) {
      throw new Error("The privacy policy page does not match its latest published version.");
    }

    if (
      latestVersion?.version === INITIAL_PRIVACY_POLICY_VERSION &&
      latestVersion.content === initialPrivacyPolicyContent &&
      (!latestVersion.contentEn?.trim() || !latestVersion.contentZh?.trim())
    ) {
      await tx
        .update(privacyPolicyVersions)
        .set({
          contentEn: latestVersion.contentEn?.trim()
            ? latestVersion.contentEn
            : INITIAL_PRIVACY_POLICY_CONTENT_EN,
          contentZh: latestVersion.contentZh?.trim()
            ? latestVersion.contentZh
            : INITIAL_PRIVACY_POLICY_CONTENT_ZH,
        })
        .where(eq(privacyPolicyVersions.id, latestVersion.id));
    }

    const [legacyVersion] = await tx
      .select()
      .from(privacyPolicyVersions)
      .where(eq(privacyPolicyVersions.version, LEGACY_PRIVACY_POLICY_VERSION))
      .limit(1);
    if (legacyVersion) {
      if (
        legacyVersion.content !== LEGACY_PRIVACY_POLICY_CONTENT ||
        legacyVersion.effectiveDate !== LEGACY_PRIVACY_POLICY_EFFECTIVE_DATE
      ) {
        throw new Error("The archived privacy policy does not match its original fixed content.");
      }
    } else {
      const [sequenceOneVersion] = await tx
        .select()
        .from(privacyPolicyVersions)
        .where(eq(privacyPolicyVersions.sequence, 1))
        .limit(1);
      if (sequenceOneVersion) {
        if (latestVersion?.id !== sequenceOneVersion.id || latestVersion.sequence !== 1) {
          throw new Error("Cannot reserve the first privacy policy sequence for the archived version.");
        }
        await tx
          .update(privacyPolicyVersions)
          .set({ sequence: 2 })
          .where(eq(privacyPolicyVersions.id, sequenceOneVersion.id));
      }
      await tx.insert(privacyPolicyVersions).values({
        sequence: 1,
        version: LEGACY_PRIVACY_POLICY_VERSION,
        effectiveDate: LEGACY_PRIVACY_POLICY_EFFECTIVE_DATE,
        title: PRIVACY_POLICY_TITLE,
        content: LEGACY_PRIVACY_POLICY_CONTENT,
      });
    }

    return post;
  });
}

export async function getCurrentPrivacyPolicy() {
  const [policy] = await db
    .select()
    .from(privacyPolicyVersions)
    .orderBy(desc(privacyPolicyVersions.sequence))
    .limit(1);
  return policy;
}

export async function listPrivacyPolicyVersions() {
  return db
    .select({
      id: privacyPolicyVersions.id,
      sequence: privacyPolicyVersions.sequence,
      version: privacyPolicyVersions.version,
      effectiveDate: privacyPolicyVersions.effectiveDate,
      title: privacyPolicyVersions.title,
      publishedAt: privacyPolicyVersions.publishedAt,
      publishedByName: users.name,
    })
    .from(privacyPolicyVersions)
    .leftJoin(users, eq(users.id, privacyPolicyVersions.publishedBy))
    .orderBy(desc(privacyPolicyVersions.sequence));
}

export async function getPrivacyPolicyVersion(version: string) {
  const [policy] = await db
    .select({
      id: privacyPolicyVersions.id,
      sequence: privacyPolicyVersions.sequence,
      version: privacyPolicyVersions.version,
      effectiveDate: privacyPolicyVersions.effectiveDate,
      title: privacyPolicyVersions.title,
      content: privacyPolicyVersions.content,
      contentEn: privacyPolicyVersions.contentEn,
      contentZh: privacyPolicyVersions.contentZh,
      publishedAt: privacyPolicyVersions.publishedAt,
      publishedByName: users.name,
    })
    .from(privacyPolicyVersions)
    .leftJoin(users, eq(users.id, privacyPolicyVersions.publishedBy))
    .where(eq(privacyPolicyVersions.version, version))
    .limit(1);
  return policy;
}

export async function publishPrivacyPolicy(
  input: PrivacyPolicyPublicationInput,
  publishedBy: string,
) {
  const metadata = parsePrivacyPolicyMetadata(input.content);
  if (
    !metadata ||
    metadata.version !== input.version ||
    metadata.effectiveDate !== input.effectiveDate
  ) {
    throw new InvalidPrivacyPolicyPublicationError(
      "문안의 버전·시행일과 입력한 값이 일치하지 않습니다.",
    );
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${PRIVACY_POLICY_LOCK}))`);

    const [post] = await tx
      .select()
      .from(posts)
      .where(eq(posts.slug, PRIVACY_POLICY_SLUG))
      .limit(1)
      .for("update");
    if (!post || post.postType !== "page") {
      throw new InvalidPrivacyPolicyPublicationError("개인정보처리방침 페이지를 찾을 수 없습니다.");
    }

    const [latestVersion] = await tx
      .select()
      .from(privacyPolicyVersions)
      .orderBy(desc(privacyPolicyVersions.sequence))
      .limit(1);
    const contentEn = normalizePolicyTranslation(input.contentEn);
    const contentZh = normalizePolicyTranslation(input.contentZh);
    if (
      latestVersion?.version === input.version &&
      latestVersion.effectiveDate === input.effectiveDate &&
      latestVersion.content === input.content
    ) {
      const [updated] = await tx
        .update(privacyPolicyVersions)
        .set({
          contentEn: input.contentEn === undefined ? latestVersion.contentEn : contentEn,
          contentZh: input.contentZh === undefined ? latestVersion.contentZh : contentZh,
        })
        .where(eq(privacyPolicyVersions.id, latestVersion.id))
        .returning();
      return updated;
    }
    const sequence = (latestVersion?.sequence ?? 0) + 1;
    const [published] = await tx
      .insert(privacyPolicyVersions)
      .values({
        sequence,
        version: input.version,
        effectiveDate: input.effectiveDate,
        title: PRIVACY_POLICY_TITLE,
        content: input.content,
        contentEn,
        contentZh,
        publishedBy,
      })
      .returning();

    const [translation] = await tx
      .select()
      .from(postTranslations)
      .where(and(
        eq(postTranslations.postId, post.id),
        eq(postTranslations.locale, "ko"),
      ))
      .limit(1)
      .for("update");
    if (translation) {
      await tx
        .update(postTranslations)
        .set({
          title: PRIVACY_POLICY_TITLE,
          subtitle: null,
          excerpt: "KSCC.KR 개인정보 처리방침 한국어 원문",
          content: input.content,
          updatedAt: new Date(),
        })
        .where(eq(postTranslations.id, translation.id));
    } else {
      await tx.insert(postTranslations).values({
        postId: post.id,
        locale: "ko",
        title: PRIVACY_POLICY_TITLE,
        subtitle: null,
        excerpt: "KSCC.KR 개인정보 처리방침 한국어 원문",
        content: input.content,
      });
    }

    const [publisher] = await tx
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, publishedBy))
      .limit(1);
    await tx.insert(postTranslationHistory).values({
      postId: post.id,
      locale: "ko",
      changedBy: publishedBy,
      changedByName: publisher?.name || "관리자",
    });

    return published;
  });
}