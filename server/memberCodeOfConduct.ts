import { and, desc, eq, sql } from "drizzle-orm";
import {
  memberCodeOfConductVersions,
  postTranslations,
  posts,
  postTranslationHistory,
  users,
} from "@shared/schema";
import {
  INITIAL_MEMBER_CODE_OF_CONDUCT_CONTENT,
  MEMBER_CODE_OF_CONDUCT_POLICY_LOCK,
  MEMBER_CODE_OF_CONDUCT_SLUG,
  MEMBER_CODE_OF_CONDUCT_TITLE,
} from "@shared/memberCodeOfConduct";
import {
  INITIAL_MEMBER_CODE_OF_CONDUCT_CONTENT_EN,
  INITIAL_MEMBER_CODE_OF_CONDUCT_CONTENT_ZH,
} from "@shared/memberCodeOfConductTranslations";
import { db } from "./db";

export class StaleMemberCodeOfConductConsentError extends Error {
  constructor() {
    super("The member code of conduct changed during registration.");
    this.name = "StaleMemberCodeOfConductConsentError";
  }
}

export async function ensureMemberCodeOfConductPage() {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${MEMBER_CODE_OF_CONDUCT_POLICY_LOCK}))`);

    let [post] = await tx
      .select()
      .from(posts)
      .where(eq(posts.slug, MEMBER_CODE_OF_CONDUCT_SLUG))
      .limit(1)
      .for("update");

    if (post && post.postType !== "page") {
      throw new Error("The reserved member code of conduct slug belongs to a non-page post.");
    }

    if (!post) {
      [post] = await tx
        .insert(posts)
        .values({
          postType: "page",
          status: "published",
          visibility: "public",
          slug: MEMBER_CODE_OF_CONDUCT_SLUG,
          primaryLocale: "ko",
          publishedAt: new Date(),
        })
        .onConflictDoNothing({ target: posts.slug })
        .returning();
      if (!post) {
        [post] = await tx
          .select()
          .from(posts)
          .where(eq(posts.slug, MEMBER_CODE_OF_CONDUCT_SLUG))
          .limit(1)
          .for("update");
      }
    }
    if (!post) throw new Error("Unable to create the member code of conduct page.");

    let [translation] = await tx
      .select()
      .from(postTranslations)
      .where(and(
        eq(postTranslations.postId, post.id),
        eq(postTranslations.locale, "ko"),
      ))
      .limit(1)
      .for("update");

    if (!translation) {
      [translation] = await tx
        .insert(postTranslations)
        .values({
          postId: post.id,
          locale: "ko",
          title: MEMBER_CODE_OF_CONDUCT_TITLE,
          subtitle: null,
          excerpt: "KSCC 회원 행동강령 및 윤리규정 한국어 전문",
          content: INITIAL_MEMBER_CODE_OF_CONDUCT_CONTENT,
        })
        .returning();
    }

    const [latestVersion] = await tx
      .select()
      .from(memberCodeOfConductVersions)
      .orderBy(desc(memberCodeOfConductVersions.version))
      .limit(1);

    if (!latestVersion) {
      if (translation.content !== INITIAL_MEMBER_CODE_OF_CONDUCT_CONTENT) {
        throw new Error("The member code of conduct page has no matching publication history.");
      }
      await tx.insert(memberCodeOfConductVersions).values({
        version: 1,
        title: MEMBER_CODE_OF_CONDUCT_TITLE,
        content: INITIAL_MEMBER_CODE_OF_CONDUCT_CONTENT,
        contentEn: INITIAL_MEMBER_CODE_OF_CONDUCT_CONTENT_EN,
        contentZh: INITIAL_MEMBER_CODE_OF_CONDUCT_CONTENT_ZH,
        publishedAt: post.publishedAt ?? new Date(),
      });
    } else if (
      latestVersion.title !== translation.title ||
      latestVersion.content !== translation.content
    ) {
      throw new Error("The member code of conduct page does not match its latest published version.");
    }

    if (
      latestVersion?.version === 1 &&
      latestVersion.content === INITIAL_MEMBER_CODE_OF_CONDUCT_CONTENT &&
      (!latestVersion.contentEn?.trim() || !latestVersion.contentZh?.trim())
    ) {
      await tx
        .update(memberCodeOfConductVersions)
        .set({
          contentEn: latestVersion.contentEn?.trim()
            ? latestVersion.contentEn
            : INITIAL_MEMBER_CODE_OF_CONDUCT_CONTENT_EN,
          contentZh: latestVersion.contentZh?.trim()
            ? latestVersion.contentZh
            : INITIAL_MEMBER_CODE_OF_CONDUCT_CONTENT_ZH,
        })
        .where(eq(memberCodeOfConductVersions.id, latestVersion.id));
    }

    return post;
  });
}

export async function getCurrentMemberCodeOfConduct() {
  const [post] = await db
    .select({
      id: posts.id,
      status: posts.status,
      title: postTranslations.title,
      translationContent: postTranslations.content,
    })
    .from(posts)
    .innerJoin(postTranslations, and(
      eq(postTranslations.postId, posts.id),
      eq(postTranslations.locale, "ko"),
    ))
    .where(eq(posts.slug, MEMBER_CODE_OF_CONDUCT_SLUG))
    .limit(1);

  if (!post || post.status !== "published") return undefined;
  const [latestVersion] = await db
    .select()
    .from(memberCodeOfConductVersions)
    .orderBy(desc(memberCodeOfConductVersions.version))
    .limit(1);
  if (
    !latestVersion ||
    latestVersion.title !== post.title ||
    latestVersion.content !== post.translationContent
  ) return undefined;

  return {
    version: latestVersion.version,
    title: latestVersion.title,
    content: latestVersion.content,
    contentEn: latestVersion.contentEn,
    contentZh: latestVersion.contentZh,
    publishedAt: latestVersion.publishedAt,
  };
}

export async function getMemberCodeOfConductVersion(version: number) {
  const [row] = await db
    .select({
      version: memberCodeOfConductVersions.version,
      title: memberCodeOfConductVersions.title,
      content: memberCodeOfConductVersions.content,
      contentEn: memberCodeOfConductVersions.contentEn,
      contentZh: memberCodeOfConductVersions.contentZh,
      publishedAt: memberCodeOfConductVersions.publishedAt,
      publishedBy: memberCodeOfConductVersions.publishedBy,
      publishedByName: users.name,
    })
    .from(memberCodeOfConductVersions)
    .leftJoin(users, eq(users.id, memberCodeOfConductVersions.publishedBy))
    .where(eq(memberCodeOfConductVersions.version, version))
    .limit(1);
  return row;
}

export async function listMemberCodeOfConductVersions() {
  return db
    .select({
      version: memberCodeOfConductVersions.version,
      title: memberCodeOfConductVersions.title,
      publishedAt: memberCodeOfConductVersions.publishedAt,
      publishedByName: users.name,
    })
    .from(memberCodeOfConductVersions)
    .leftJoin(users, eq(users.id, memberCodeOfConductVersions.publishedBy))
    .orderBy(desc(memberCodeOfConductVersions.version));
}

export async function publishMemberCodeOfConduct(
  content: string,
  publishedBy: string,
  contentEn?: string | null,
  contentZh?: string | null,
) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${MEMBER_CODE_OF_CONDUCT_POLICY_LOCK}))`);

    const [post] = await tx
      .select()
      .from(posts)
      .where(eq(posts.slug, MEMBER_CODE_OF_CONDUCT_SLUG))
      .limit(1)
      .for("update");
    if (!post || post.postType !== "page") {
      throw new Error("The member code of conduct page is not available.");
    }

    const [translation] = await tx
      .select()
      .from(postTranslations)
      .where(and(
        eq(postTranslations.postId, post.id),
        eq(postTranslations.locale, "ko"),
      ))
      .limit(1)
      .for("update");
    if (!translation) throw new Error("The member code of conduct translation is missing.");

    const [current] = await tx
      .select()
      .from(memberCodeOfConductVersions)
      .orderBy(desc(memberCodeOfConductVersions.version))
      .limit(1);
    if (!current) throw new Error("The initial member code of conduct version is missing.");
    const isSameKoreanDocument =
      post.status === "published" &&
      current.title === MEMBER_CODE_OF_CONDUCT_TITLE &&
      current.content === content &&
      translation.content === content;
    if (isSameKoreanDocument) {
      const nextContentEn = contentEn === undefined
        ? current.contentEn
        : contentEn?.trim() ? contentEn : null;
      const nextContentZh = contentZh === undefined
        ? current.contentZh
        : contentZh?.trim() ? contentZh : null;
      if (current.contentEn === nextContentEn && current.contentZh === nextContentZh) {
        return current;
      }
      const [updated] = await tx
        .update(memberCodeOfConductVersions)
        .set({ contentEn: nextContentEn, contentZh: nextContentZh })
        .where(eq(memberCodeOfConductVersions.id, current.id))
        .returning();
      return updated;
    }

    const now = new Date();
    if (
      translation.title !== MEMBER_CODE_OF_CONDUCT_TITLE ||
      translation.content !== content
    ) {
      const [actor] = await tx
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, publishedBy))
        .limit(1);
      await tx
        .update(postTranslations)
        .set({
          title: MEMBER_CODE_OF_CONDUCT_TITLE,
          content,
          updatedAt: now,
        })
        .where(eq(postTranslations.id, translation.id));
      await tx.insert(postTranslationHistory).values({
        postId: post.id,
        locale: "ko",
        changedBy: publishedBy,
        changedByName: actor?.name || "알 수 없음",
        changedAt: now,
      });
    }

    if (post.status !== "published") {
      await tx
        .update(posts)
        .set({ status: "published", publishedAt: now, updatedAt: now })
        .where(eq(posts.id, post.id));
    }

    const [publishedVersion] = await tx
      .insert(memberCodeOfConductVersions)
      .values({
        version: current.version + 1,
        title: MEMBER_CODE_OF_CONDUCT_TITLE,
        content,
        contentEn: contentEn?.trim() ? contentEn : null,
        contentZh: contentZh?.trim() ? contentZh : null,
        publishedBy,
        publishedAt: now,
      })
      .returning();
    return publishedVersion;
  });
}