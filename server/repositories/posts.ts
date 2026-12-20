import { 
  users, members, eventRegistrations, inquiries, 
  posts, postTranslations, postTranslationHistory, postMeta, 
  tiers, roles, userMemberships, 
  type Post, type InsertPost, type PostTranslation, type InsertPostTranslation,
  type PostMeta, type PostWithTranslations,
} from "@shared/schema";
import { db } from "../db";
import { eq, desc, asc, and, or, gte, lte, gt, isNull, isNotNull, count, sql, inArray, ne, exists, not } from "drizzle-orm";
import {
  canReadPost,
  canManagePostType,
  publicPostAccess,
  type PostAccessContext,
} from "../postAccess";
import { getPostPermissionKey, postPermissionKeys } from "../postPermissions";
import { hasPermission } from "../permissions";
import type { } from "@shared/policies";
import { } from "@shared/memberCodeOfConduct";
import { } from "../memberCodeOfConduct";
import { } from "../privacyPolicy";
import { } from "@shared/privacyPolicy";
import { parseEventDateTime } from "@shared/eventDateTime";
import {
  RESOURCE_ACL_SYNC_META_KEY,
} from "../postScheduling";
import {
  canExposeMetaKey,
  isMetaKeyForPostType,
  PostMetaValidationError,
  validatePostMetaValue,
} from "@shared/postMetaKeys";
import { RESOURCE_META_KEYS } from "@shared/postMetaKeys";
import type { AdminDashboardSnapshot } from "@shared/adminDashboard";
import { MAX_ADMIN_COLLECTION_PAGE_SIZE, MAX_POST_PAGE_SIZE, PageTranslationHistoryEntry, boundedOffset, boundedPageSize, getPostMetaValueColumns, getStoredPostMetaValue, isValidStoredPostMeta, preparePostUpdate, validatePostWrite } from "./shared";

export class PostRepository {
  // Unified Posts System
  // Posts
  async getPostAccessContext(userId?: string, managementRequested = false): Promise<PostAccessContext> {
    if (!userId) return publicPostAccess;

    const [user] = await db
      .select({ id: users.id, role: users.role, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user?.isActive) return publicPostAccess;

    // The account row, not a query parameter or token claim, is the authority
    // for administrator access.
    if (user.role === "admin") {
      return {
        userId,
        isAdmin: true,
        isEditor: false,
        managedPostTypes: new Set(Object.keys(postPermissionKeys)),
        canReadMembers: true,
        canReadPremium: true,
      };
    }

    const now = new Date();
    const [activeMemberships, managedPostTypes] = await Promise.all([
      db
        .select({ tierCode: tiers.code, roleCode: roles.code })
        .from(userMemberships)
        .innerJoin(tiers, eq(userMemberships.tierId, tiers.id))
        .innerJoin(roles, eq(userMemberships.roleId, roles.id))
        .where(and(
          eq(userMemberships.userId, userId),
          eq(userMemberships.isActive, true),
          eq(tiers.isActive, true),
          eq(roles.isActive, true),
          lte(userMemberships.startedAt, now),
          or(isNull(userMemberships.expiresAt), gt(userMemberships.expiresAt, now)),
        )),
      managementRequested
        ? Promise.all(
            Object.entries(postPermissionKeys).map(async ([postType]) => {
              const permission = getPostPermissionKey(
                postType as keyof typeof postPermissionKeys,
                "read",
              );
              return permission && await hasPermission(userId, permission) ? postType : undefined;
            }),
          ).then((postTypes) => new Set(postTypes.filter((postType): postType is string => Boolean(postType))))
        : Promise.resolve(new Set<string>()),
    ]);

    const premiumTiers = new Set([
      "PRO", "CORP", "PARTNER", "ADMIN",
      "PREMIUM", "SILVER", "GOLD", "PLATINUM",
    ]);
    const editorAccount = user.role === "operator" ||
      activeMemberships.some(({ roleCode }) => roleCode === "editor" || roleCode === "operator");

    return {
      userId,
      isAdmin: false,
      isEditor: managementRequested && editorAccount && managedPostTypes.size > 0,
      managedPostTypes,
      canReadMembers: activeMemberships.length > 0,
      canReadPremium: activeMemberships.some(({ tierCode }) =>
        premiumTiers.has(tierCode.toUpperCase()),
      ),
    };
  }

  async getPost(id: string): Promise<Post | undefined> {
    const [post] = await db.select().from(posts).where(eq(posts.id, id));
    return post || undefined;
  }

  async getPostBySlug(slug: string): Promise<Post | undefined> {
    const [post] = await db.select().from(posts).where(eq(posts.slug, slug));
    return post || undefined;
  }

  async getPostByObjectPath(objectPath: string): Promise<Post | undefined> {
    const [result] = await db
      .select({ post: posts })
      .from(postMeta)
      .innerJoin(posts, eq(postMeta.postId, posts.id))
      .where(and(
        eq(postMeta.key, "resource.fileUrl"),
        or(
          eq(postMeta.valueText, objectPath),
          sql`${postMeta.value} = ${JSON.stringify(objectPath)}::jsonb`,
        )!,
      ));
    return result?.post;
  }

  async claimDueScheduledPosts(now: Date, limit: number): Promise<Post[]> {
    const boundedLimit = boundedPageSize(limit, 100);
    return db.transaction(async (tx) => {
      const approvedResourceReview = exists(
        tx.select({ id: postMeta.id }).from(postMeta).where(and(
          eq(postMeta.postId, posts.id),
          eq(postMeta.key, RESOURCE_META_KEYS.reviewStatus),
          eq(postMeta.valueText, "approved"),
        )),
      );
      const regionalResource = exists(
        tx.select({ id: postMeta.id }).from(postMeta).where(and(
          eq(postMeta.postId, posts.id),
          eq(postMeta.key, RESOURCE_META_KEYS.contentType),
          eq(postMeta.valueText, "region"),
        )),
      );
      const regionalReviewIsCurrent = exists(
        tx.select({ id: postMeta.id }).from(postMeta).where(and(
          eq(postMeta.postId, posts.id),
          eq(postMeta.key, RESOURCE_META_KEYS.reviewDueAt),
          gte(postMeta.valueText, sql`to_char(${now}::date, 'YYYY-MM-DD')`),
        )),
      );
      const resourcePublicationIsEligible = and(
        approvedResourceReview,
        or(not(regionalResource), regionalReviewIsCurrent),
      );
      // The row lock and the status transition share one transaction. A
      // second instance skips these rows and cannot publish them twice.
      const duePosts = await tx
        .select()
        .from(posts)
        .where(and(
          eq(posts.status, "draft"),
          isNotNull(posts.scheduledAt),
          lte(posts.scheduledAt, now),
          isNull(posts.publishedAt),
          or(isNull(posts.expiresAt), gt(posts.expiresAt, now)),
          or(isNull(posts.expiresAt), gt(posts.expiresAt, posts.scheduledAt)),
          or(ne(posts.postType, "resource"), resourcePublicationIsEligible),
        )!)
        .orderBy(asc(posts.scheduledAt))
        .limit(boundedLimit)
        .for("update", { skipLocked: true });

      const publishedPosts: Post[] = [];
      for (const post of duePosts) {
        const [publishedPost] = await tx
          .update(posts)
          .set({
            status: "published",
            // The scheduled instant is the canonical publication instant.
            // `now` is used only for a legacy row missing scheduledAt.
            publishedAt: post.scheduledAt || now,
            updatedAt: now,
          })
          .where(and(
            eq(posts.id, post.id),
            eq(posts.status, "draft"),
            isNull(posts.publishedAt),
          )!)
          .returning();
        if (publishedPost) publishedPosts.push(publishedPost);
      }
      return publishedPosts;
    });
  }

  async getResourcePostsNeedingAcl(now: Date, limit: number): Promise<Post[]> {
    const expectedMarker = sql`concat(
      to_char(${posts.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      ':',
      CASE
        WHEN ${posts.status} = 'published'
          AND ${posts.visibility} = 'public'
          AND (${posts.publishedAt} IS NULL OR ${posts.publishedAt} <= ${now})
          AND (${posts.expiresAt} IS NULL OR ${posts.expiresAt} > ${now})
        THEN 'public'
        ELSE 'private'
      END
    )`;

    return db
      .select()
      .from(posts)
      .where(and(
        eq(posts.postType, "resource"),
        sql`EXISTS (
          SELECT 1
          FROM ${postMeta} AS resource_file
          WHERE resource_file.post_id = ${posts.id}
            AND resource_file.meta_key = 'resource.fileUrl'
            AND (resource_file.value_text IS NOT NULL OR resource_file.meta_value IS NOT NULL)
        )`,
        sql`NOT EXISTS (
          SELECT 1
          FROM ${postMeta} AS acl_marker
          WHERE acl_marker.post_id = ${posts.id}
            AND acl_marker.meta_key = ${RESOURCE_ACL_SYNC_META_KEY}
            AND acl_marker.value_text = ${expectedMarker}
        )`,
      )!)
      .orderBy(asc(posts.updatedAt))
      .limit(boundedPageSize(limit, 100));
  }

  async getLocalizedPostTranslations(
    postId: string,
    primaryLocale: string,
    locale?: string,
    includeDefaultLocale = false,
  ): Promise<PostTranslation[]> {
    if (!locale) {
      return db
        .select()
        .from(postTranslations)
        .where(eq(postTranslations.postId, postId));
    }

    // The home page prefers the requested language, then Korean (the site's
    // default language), then the post's configured primary locale. Keep the
    // existing fallback behavior for other page types.
    const locales = Array.from(new Set([
      locale,
      ...(includeDefaultLocale ? ["ko"] : []),
      primaryLocale,
    ]));
    const translations = await db
      .select()
      .from(postTranslations)
      .where(and(
        eq(postTranslations.postId, postId),
        inArray(postTranslations.locale, locales as any),
      ));

    // Preserve the old "first available translation" fallback for incomplete content.
    if (translations.length === 0) {
      return db
        .select()
        .from(postTranslations)
        .where(eq(postTranslations.postId, postId))
        .limit(1);
    }
    const localeOrder = new Map(locales.map((value, index) => [value, index]));
    return translations.sort(
      (a, b) => (localeOrder.get(a.locale) ?? locales.length) -
        (localeOrder.get(b.locale) ?? locales.length),
    );
  }

  async getPostBySlugWithTranslations(
    slug: string,
    locale?: string,
    access: PostAccessContext = publicPostAccess,
  ): Promise<PostWithTranslations | undefined> {
    const post = await this.getPostBySlug(slug);
    if (!post || !canReadPost(post, access)) return undefined;

    const [translations, meta] = await Promise.all([
      this.getLocalizedPostTranslations(
        post.id,
        post.primaryLocale,
        locale,
        slug === "home",
      ),
      this.getPostMetaAll(post.id, access),
    ]);
    const registrationCount = post.postType === "event"
      ? await this.getActiveEventRegistrationCount(post.id)
      : undefined;

    return {
      ...post,
      translations,
      meta,
      ...(registrationCount !== undefined ? { registrationCount } : {}),
    };
  }

  async getPostWithTranslations(
    id: string,
    locale?: string,
    access: PostAccessContext = publicPostAccess,
  ): Promise<PostWithTranslations | undefined> {
    const post = await this.getPost(id);
    if (!post || !canReadPost(post, access)) return undefined;

    const [translations, meta] = await Promise.all([
      this.getLocalizedPostTranslations(id, post.primaryLocale, locale),
      this.getPostMetaAll(id, access),
    ]);
    const registrationCount = post.postType === "event"
      ? await this.getActiveEventRegistrationCount(id)
      : undefined;

    return {
      ...post,
      translations,
      meta,
      ...(registrationCount !== undefined ? { registrationCount } : {}),
    };
  }

  async getActiveEventRegistrationCount(eventId: string): Promise<number> {
    const [{ activeCount }] = await db
      .select({ activeCount: count() })
      .from(eventRegistrations)
      .where(and(
        eq(eventRegistrations.eventId, eventId),
        ne(eventRegistrations.status, "cancelled"),
      ));
    return Number(activeCount || 0);
  }

  async getPosts(filters?: {
    postType?: string;
    status?: string;
    visibility?: string;
    authorId?: string;
    isFeatured?: boolean;
    tags?: string[];
    resourceType?: string;
    region?: string;
    industry?: string;
    search?: string;
    category?: string;
    publishedAfter?: Date;
    publishedBefore?: Date;
    upcoming?: boolean;
    includeUndated?: boolean;
    locale?: string;
    compact?: boolean;
    limit?: number;
    offset?: number;
    access?: PostAccessContext;
  }): Promise<{ posts: PostWithTranslations[]; total: number }> {
    let query = db.select().from(posts);
    let countQuery = db.select({ count: count() }).from(posts);

    const conditions = [];
    const eventStartDate = filters?.upcoming && filters?.postType === "event"
      ? sql<Date | null>`(
          SELECT COALESCE(
            ${postMeta.valueTimestamp},
            CASE
              WHEN ${postMeta.valueText} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
              THEN (${postMeta.valueText}::timestamp AT TIME ZONE 'Asia/Seoul')::timestamp
              ELSE NULL
            END
          )
          FROM ${postMeta}
          WHERE ${postMeta.postId} = ${posts.id}
            AND ${postMeta.key} IN ('event.eventDate', 'event.date')
          ORDER BY CASE WHEN ${postMeta.key} = 'event.eventDate' THEN 0 ELSE 1 END
          LIMIT 1
        )`
      : undefined;
    const eventEndDate = filters?.upcoming && filters?.postType === "event"
      ? sql<Date | null>`(
          SELECT COALESCE(
            ${postMeta.valueTimestamp},
            CASE
              WHEN ${postMeta.valueText} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
              THEN (${postMeta.valueText}::timestamp AT TIME ZONE 'Asia/Seoul')::timestamp
              ELSE NULL
            END
          )
          FROM ${postMeta}
          WHERE ${postMeta.postId} = ${posts.id}
            AND ${postMeta.key} = 'event.endDate'
          LIMIT 1
        )`
      : undefined;
    // An event remains relevant to the homepage until it ends. Events without
    // an end date fall back to their start date for the upcoming filter.
    const upcomingEventDate = eventStartDate && eventEndDate
      ? sql<Date | null>`COALESCE(${eventEndDate}, ${eventStartDate})`
      : undefined;
    const includeUndatedUpcomingEvents = filters?.includeUndated === true
      && filters?.upcoming === true
      && filters?.postType === "event";

    if (filters?.postType) {
      conditions.push(eq(posts.postType, filters.postType as any));
    }

    const access = filters?.access || publicPostAccess;

    if (access.isAdmin && filters?.status) {
      conditions.push(eq(posts.status, filters.status as any));
    } else if (canManagePostType(access, filters?.postType || "")) {
      // Editor lists are scoped to the requested post type and expose only
      // editable states. Archived content remains an administrator concern.
      if (filters?.status) {
        if (filters.status === "draft" || filters.status === "published") {
          conditions.push(eq(posts.status, filters.status as any));
        } else {
          conditions.push(sql`FALSE`);
        }
      } else {
        conditions.push(inArray(posts.status, ["draft", "published"] as any));
      }
      const now = new Date();
      if (filters?.status !== "draft") {
        conditions.push(or(
          eq(posts.status, "draft"),
          and(
            eq(posts.status, "published"),
            or(isNull(posts.publishedAt), lte(posts.publishedAt, now)),
            or(isNull(posts.expiresAt), gt(posts.expiresAt, now)),
          ),
        )!);
      }
    } else if (!access.isAdmin) {
      conditions.push(eq(posts.status, "published"));
    }

    if (access.isAdmin && filters?.visibility) {
      conditions.push(eq(posts.visibility, filters.visibility as any));
    } else if (!access.isAdmin) {
      const readableVisibilities = ["public"];
      if (access.canReadMembers) readableVisibilities.push("members");
      if (access.canReadPremium) readableVisibilities.push("premium");

      if (filters?.visibility && !readableVisibilities.includes(filters.visibility)) {
        conditions.push(sql`FALSE`);
      } else {
        conditions.push(inArray(posts.visibility, readableVisibilities as any));
      }
      if (!canManagePostType(access, filters?.postType || "")) {
        conditions.push(or(
          isNull(posts.publishedAt),
          lte(posts.publishedAt, new Date()),
        )!);
        conditions.push(or(
          isNull(posts.expiresAt),
          gt(posts.expiresAt, new Date()),
        )!);
      } else if (filters?.visibility === "internal") {
        conditions.push(sql`FALSE`);
      }
    }

    if (access.isEditor && filters?.postType && !canManagePostType(access, filters.postType)) {
      conditions.push(sql`FALSE`);
    } else if (access.isEditor && !filters?.postType) {
      // Management reads must always name the post type being managed; do not
      // turn an editor context into a cross-type content search.
      conditions.push(sql`FALSE`);
    }

    if (filters?.authorId) {
      conditions.push(eq(posts.authorId, filters.authorId));
    }

    if (filters?.isFeatured !== undefined) {
      conditions.push(eq(posts.isFeatured, filters.isFeatured));
    }

    if (filters?.publishedAfter) {
      conditions.push(gte(posts.publishedAt, filters.publishedAfter));
    }

    if (filters?.publishedBefore) {
      conditions.push(lte(posts.publishedAt, filters.publishedBefore));
    }

    // Tags filtering using JSONB ? operator (checks if any filter tag exists in post tags)
    if (filters?.tags && filters.tags.length > 0) {
      const tagConditions = filters.tags.map(tag => 
        sql`${posts.tags}::jsonb ? ${tag}`
      );
      if (tagConditions.length > 0) {
        conditions.push(or(...tagConditions)!);
      }
    }

    if (filters?.category) {
      const categoryKey = filters.postType === "event"
        ? "event.category"
        : filters.postType === "resource"
          ? "resource.category"
          : undefined;
      conditions.push(categoryKey
        ? sql`EXISTS (
            SELECT 1 FROM ${postMeta}
            WHERE ${postMeta.postId} = ${posts.id}
              AND ${postMeta.key} = ${categoryKey}
              AND COALESCE(${postMeta.valueText}, ${postMeta.value}::text) ILIKE ${filters.category}
          )`
        : sql`${posts.tags}::jsonb ? ${filters.category}`);
    }

    if (filters?.resourceType) {
      conditions.push(sql`EXISTS (
        SELECT 1 FROM ${postMeta}
        WHERE ${postMeta.postId} = ${posts.id}
          AND ${postMeta.key} = 'resource.contentType'
          AND COALESCE(${postMeta.valueText}, ${postMeta.value}::text) ILIKE ${filters.resourceType}
      )`);
    }
    if (filters?.region) {
      conditions.push(sql`EXISTS (
        SELECT 1 FROM ${postMeta}
        WHERE ${postMeta.postId} = ${posts.id}
          AND ${postMeta.key} = 'resource.region'
          AND COALESCE(${postMeta.valueText}, ${postMeta.value}::text) ILIKE ${filters.region}
      )`);
    }
    if (filters?.industry) {
      conditions.push(sql`EXISTS (
        SELECT 1 FROM ${postMeta}
        WHERE ${postMeta.postId} = ${posts.id}
          AND ${postMeta.key} = 'resource.industry'
          AND COALESCE(${postMeta.valueText}, ${postMeta.value}::text) ILIKE ${filters.industry}
      )`);
    }

    // Search filtering (slug + translations)
    if (filters?.search) {
      const searchTerm = `%${filters.search}%`;
      conditions.push(sql`(EXISTS (
        SELECT 1 FROM ${postTranslations}
        WHERE ${postTranslations.postId} = ${posts.id}
          AND (
            ${postTranslations.title} ILIKE ${searchTerm}
            OR ${postTranslations.content} ILIKE ${searchTerm}
            OR ${postTranslations.excerpt} ILIKE ${searchTerm}
          )
      ) OR ${posts.slug} ILIKE ${searchTerm} OR ${posts.tags}::text ILIKE ${searchTerm})`);
    }

    // Current and upcoming events filtering (SQL-level for correct pagination).
    // Use the end date when present so an event in progress remains visible.
    if (upcomingEventDate) {
      conditions.push(includeUndatedUpcomingEvents
        ? sql`(${eventStartDate} IS NULL OR ${upcomingEventDate} >= CURRENT_TIMESTAMP)`
        : sql`${upcomingEventDate} >= CURRENT_TIMESTAMP`);
    }

    if (conditions.length > 0) {
      const whereCondition = and(...conditions);
      if (whereCondition) {
        // @ts-expect-error - Drizzle ORM type inference issue, works at runtime
        query = query.where(whereCondition);
        // @ts-expect-error - Drizzle ORM type inference issue, works at runtime
        countQuery = countQuery.where(whereCondition);
      }
    }

    const postsQuery = query
      .orderBy(
        ...(upcomingEventDate
          ? includeUndatedUpcomingEvents
            ? [sql`${eventStartDate} IS NULL`, asc(eventStartDate!), asc(posts.id)]
            : [asc(eventStartDate!), asc(posts.id)]
          : [desc(posts.publishedAt), desc(posts.id)]),
      )
      .limit(boundedPageSize(filters?.limit, MAX_POST_PAGE_SIZE))
      .offset(boundedOffset(filters?.offset));
    const [[totalResult], postsResult] = await Promise.all([countQuery, postsQuery]);

    // Early return if no posts
    if (postsResult.length === 0) {
      return { posts: [], total: totalResult?.count || 0 };
    }

    // Batch fetch translations and meta for all posts
    const postIds = postsResult.map(p => p.id);
    
    // Public list views only need the selected locale and card metadata.
    const translationConditions = [inArray(postTranslations.postId, postIds)];
    if (filters?.locale) {
      const locales = Array.from(new Set([
        filters.locale,
        ...postsResult.map(post => post.primaryLocale),
      ]));
      translationConditions.push(inArray(postTranslations.locale, locales as any));
    }
    const allTranslations = filters?.compact
      ? await db
          .select({
            id: postTranslations.id,
            postId: postTranslations.postId,
            locale: postTranslations.locale,
            title: postTranslations.title,
            subtitle: postTranslations.subtitle,
            excerpt: postTranslations.excerpt,
            content: sql<string | null>`NULL`,
            seoTitle: postTranslations.seoTitle,
            seoDescription: postTranslations.seoDescription,
            seoKeywords: postTranslations.seoKeywords,
            createdAt: postTranslations.createdAt,
            updatedAt: postTranslations.updatedAt,
          })
          .from(postTranslations)
          .where(and(...translationConditions))
      : await db
          .select()
          .from(postTranslations)
          .where(and(...translationConditions));
    
    // Public cards only need the metadata used to render the list.
    const compactMetaKeys = filters?.postType === 'news'
      ? ['news.category', 'news.images', 'news.videos']
      : filters?.postType === 'event'
        ? ['event.eventDate', 'event.endDate', 'event.location', 'event.category', 'event.eventType', 'event.capacity', 'event.fee', 'event.registrationDeadline', 'event.speakers', 'event.program', 'event.images']
        : filters?.postType === 'resource'
          ? [
              'resource.fileUrl', 'resource.fileName', 'resource.fileType', 'resource.fileSize',
              'resource.category', 'resource.accessLevel', 'resource.contentType', 'resource.region',
              'resource.industry', 'resource.sourceName', 'resource.sourceUrl',
              'resource.sourcePublishedAt', 'resource.dataAsOf', 'resource.lastVerifiedAt',
              'resource.applicationStartAt', 'resource.applicationEndAt', 'resource.status',
              'resource.externalUrl', 'resource.documentKind', 'resource.documentLanguage',
              'resource.version', 'resource.reviewStatus', 'resource.reviewDueAt',
            ]
          : undefined;
    const metaConditions = [inArray(postMeta.postId, postIds)];
    const managementRead = access.isAdmin ||
      (filters?.postType ? canManagePostType(access, filters.postType) : false);
    const requestedMetaKeys = filters?.compact && compactMetaKeys
      ? managementRead
        ? compactMetaKeys
        : compactMetaKeys.filter((key) => {
            const postType = filters.postType!;
            return isMetaKeyForPostType(postType, key) &&
              canExposeMetaKey(postType, key, false);
          })
      : undefined;
    if (requestedMetaKeys) {
      metaConditions.push(inArray(postMeta.key, requestedMetaKeys));
    }
    const allMeta = await db
      .select()
      .from(postMeta)
      .where(and(...metaConditions));
    
    // Group translations and meta by postId
    const translationsByPost = new Map<string, typeof allTranslations>();
    const metaByPost = new Map<string, typeof allMeta>();
    
    allTranslations.forEach(t => {
      const existing = translationsByPost.get(t.postId) || [];
      translationsByPost.set(t.postId, [...existing, t]);
    });
    
    allMeta
      .filter((meta) => {
        const post = postsResult.find(({ id }) => id === meta.postId);
        if (!post) return false;
        const postManagementRead = access.isAdmin || canManagePostType(access, post.postType);
        return canExposeMetaKey(post.postType, meta.key, postManagementRead) &&
          (postManagementRead || isValidStoredPostMeta(post.postType, meta));
      })
      .forEach(m => {
      const existing = metaByPost.get(m.postId) || [];
      metaByPost.set(m.postId, [...existing, m]);
      });
    
    // Combine posts with their translations and meta
    const hydratedPosts: PostWithTranslations[] = postsResult.map(post => {
      const translations = translationsByPost.get(post.id) || [];
      const selectedTranslation = filters?.compact && filters.locale
        ? translations.find(translation => translation.locale === filters.locale)
          || translations.find(translation => translation.locale === post.primaryLocale)
        : undefined;

      return {
        ...post,
        // Compact public lists expose only the requested translation, or the
        // post's primary locale when the requested translation is unavailable.
        translations: selectedTranslation ? [selectedTranslation] : translations,
        meta: metaByPost.get(post.id) || [],
      };
    });

    // Application-layer sorting for upcoming events (by event date ASC).
    // Support the legacy event.date key while preferring event.eventDate.
    if (filters?.upcoming && filters?.postType === 'event') {
      hydratedPosts.sort((a, b) => {
        const aDateMeta = a.meta.find(m => m.key === 'event.eventDate' || m.key === 'event.date');
        const bDateMeta = b.meta.find(m => m.key === 'event.eventDate' || m.key === 'event.date');
        const aDate = aDateMeta?.valueText || aDateMeta?.valueTimestamp;
        const bDate = bDateMeta?.valueText || bDateMeta?.valueTimestamp;
        if (!aDate) return 1;  // nulls last
        if (!bDate) return -1; // nulls last
        return new Date(aDate).getTime() - new Date(bDate).getTime() ||
          a.id.localeCompare(b.id); // ASC, deterministic tie-breaker
      });
    }

    return {
      posts: hydratedPosts,
      total: totalResult?.count || 0,
    };
  }

  async getResourceCategoryCounts(
    access: PostAccessContext = publicPostAccess,
  ): Promise<Record<string, number>> {
    const conditions = [
      eq(posts.postType, "resource" as any),
      eq(posts.status, "published" as any),
    ];
    if (!access.isAdmin) {
      const readableVisibilities = ["public"];
      if (access.canReadMembers) readableVisibilities.push("members");
      if (access.canReadPremium) readableVisibilities.push("premium");

      conditions.push(inArray(posts.visibility, readableVisibilities as any));
      const now = new Date();
      conditions.push(or(
        isNull(posts.publishedAt),
        lte(posts.publishedAt, now),
      )!);
      conditions.push(or(
        isNull(posts.expiresAt),
        gt(posts.expiresAt, now),
      )!);
    }

    // Category cards only need the category metadata and the legacy tag
    // fallback. Reading these columns in one query avoids fetching every
    // resource's translations and all metadata through paginated getPosts
    // calls.
    const rows = await db
      .select({
        category: postMeta.valueText,
        tags: posts.tags,
      })
      .from(posts)
      .leftJoin(
        postMeta,
        and(
          eq(postMeta.postId, posts.id),
          eq(postMeta.key, "resource.category"),
        ),
      )
      .where(and(...conditions));

    const counts: Record<string, number> = {};
    for (const row of rows) {
      const category = row.category ||
        (Array.isArray(row.tags) ? row.tags[0] : undefined) ||
        "uncategorized";
      counts[category] = (counts[category] || 0) + 1;
    }

    return counts;
  }

  async getPublicResourceFilterOptions(): Promise<{ regions: string[]; industries: string[]; types: string[] }> {
    const now = new Date();
    const rows = await db
      .select({
        key: postMeta.key,
        value: sql<string>`COALESCE(${postMeta.valueText}, ${postMeta.value}::text)`,
      })
      .from(posts)
      .innerJoin(postMeta, eq(postMeta.postId, posts.id))
      .where(and(
        eq(posts.postType, "resource" as any),
        eq(posts.status, "published" as any),
        eq(posts.visibility, "public" as any),
        or(isNull(posts.publishedAt), lte(posts.publishedAt, now))!,
        or(isNull(posts.expiresAt), gt(posts.expiresAt, now))!,
        inArray(postMeta.key, [
          "resource.region",
          "resource.industry",
          "resource.contentType",
        ]),
      ));

    const options = {
      regions: new Set<string>(),
      industries: new Set<string>(),
      types: new Set<string>(),
    };
    for (const row of rows) {
      const value = row.value?.trim();
      if (!value) continue;
      if (row.key === "resource.region") options.regions.add(value);
      if (row.key === "resource.industry") options.industries.add(value);
      if (row.key === "resource.contentType") options.types.add(value);
    }
    return {
      regions: Array.from(options.regions).sort(),
      industries: Array.from(options.industries).sort(),
      types: Array.from(options.types).sort(),
    };
  }

  async createPost(post: InsertPost): Promise<Post> {
    const postData = {
      ...post,
      slug: post.slug || `${post.postType}-${Date.now().toString(36)}`,
    };
    validatePostWrite(postData);
    const [newPost] = await db
      .insert(posts)
      .values(postData)
      .returning();
    return newPost;
  }

  async updatePost(
    id: string,
    updates: Partial<Omit<Post, "authorId">> & { authorId?: never },
  ): Promise<Post | undefined> {
    if ("authorId" in updates) {
      throw new PostMetaValidationError("Post authorship is server-managed");
    }
    return db.transaction(async (tx) => {
      const [currentPost] = await tx
        .select()
        .from(posts)
        .where(eq(posts.id, id))
        .for("update");
      if (!currentPost) return undefined;

      const updateData = preparePostUpdate(currentPost, updates);
      validatePostWrite({ ...currentPost, ...updateData });
      const [post] = await tx
        .update(posts)
        .set({ ...updateData, updatedAt: new Date() })
        .where(eq(posts.id, id))
        .returning();
      return post || undefined;
    });
  }

  async updatePostComplete(
    id: string,
    updates: Partial<Omit<Post, "authorId">> & { authorId?: never },
    translation: InsertPostTranslation,
    metadata: Array<{ key: string; value?: any }>,
    changedBy?: string,
  ): Promise<Post | undefined> {
    if ("authorId" in updates) {
      throw new PostMetaValidationError("Post authorship is server-managed");
    }
    return db.transaction(async (tx) => {
      const [currentPost] = await tx
        .select()
        .from(posts)
        .where(eq(posts.id, id))
        .for("update");
      if (!currentPost) return undefined;

      for (const { key, value } of metadata) {
        validatePostMetaValue(currentPost.postType, key, value);
      }
      const updateData = preparePostUpdate(currentPost, updates);
      validatePostWrite({ ...currentPost, ...updateData });
      const [updatedPost] = await tx
        .update(posts)
        .set({ ...updateData, updatedAt: new Date() })
        .where(eq(posts.id, id))
        .returning();

      if (!updatedPost) return undefined;

      const [existingTranslation] = await tx
        .select()
        .from(postTranslations)
        .where(and(
          eq(postTranslations.postId, id),
          eq(postTranslations.locale, translation.locale as any),
        ))
        .limit(1);

      const translationFields = [
        "locale",
        "title",
        "subtitle",
        "excerpt",
        "content",
        "seoTitle",
        "seoDescription",
        "seoKeywords",
      ] as const;
      const translationChanged = !existingTranslation ||
        translationFields.some((field) => {
          const existingValue = existingTranslation?.[field] ?? null;
          const nextValue = translation[field] ?? null;
          return field === "seoKeywords"
            ? JSON.stringify(existingValue) !== JSON.stringify(nextValue)
            : existingValue !== nextValue;
        });

      if (existingTranslation) {
        await tx
          .update(postTranslations)
          .set({ ...translation, updatedAt: new Date() })
          .where(eq(postTranslations.id, existingTranslation.id));
      } else {
        await tx
          .insert(postTranslations)
          .values(translation);
      }

      if (currentPost.postType === "page" && changedBy && translationChanged) {
        const [actor] = await tx
          .select({ name: users.name })
          .from(users)
          .where(eq(users.id, changedBy))
          .limit(1);
        await tx.insert(postTranslationHistory).values({
          postId: id,
          locale: translation.locale,
          changedBy,
          changedByName: actor?.name || "알 수 없음",
          changedAt: new Date(),
        });
      }

      // An edit sends the complete intended metadata set. Replacing the
      // existing rows makes omitted keys explicit deletions and lets the
      // database transaction roll back the post and translation if any
      // metadata row cannot be persisted.
      const uniqueMetadata = new Map(metadata.map((item) => [item.key, item]));
      await tx.delete(postMeta).where(eq(postMeta.postId, id));
      if (uniqueMetadata.size > 0) {
        await tx.insert(postMeta).values(
          Array.from(uniqueMetadata.values()).map(({ key, value }) => ({
            postId: id,
            key,
            ...getPostMetaValueColumns(value),
          })) as any,
        );
      }

      return updatedPost;
    });
  }

  async deletePost(id: string): Promise<void> {
    await db.delete(posts).where(eq(posts.id, id));
  }

  // Post Translations
  async getPostTranslation(postId: string, locale: string): Promise<PostTranslation | undefined> {
    const [translation] = await db
      .select()
      .from(postTranslations)
      .where(and(
        eq(postTranslations.postId, postId),
        eq(postTranslations.locale, locale as any)
      ));
    return translation || undefined;
  }

  async getPostTranslations(postId: string): Promise<PostTranslation[]> {
    return db.select().from(postTranslations).where(eq(postTranslations.postId, postId));
  }

  async createPostTranslation(translation: InsertPostTranslation): Promise<PostTranslation> {
    const [newTranslation] = await db
      .insert(postTranslations)
      .values(translation)
      .returning();
    return newTranslation;
  }

  async updatePostTranslation(id: string, updates: Partial<PostTranslation>): Promise<PostTranslation | undefined> {
    const [translation] = await db
      .update(postTranslations)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(postTranslations.id, id))
      .returning();
    return translation || undefined;
  }

  async upsertPostTranslation(
    translation: InsertPostTranslation,
    changedBy?: string,
  ): Promise<PostTranslation> {
    return db.transaction(async (tx) => {
      const [post] = await tx
        .select({ postType: posts.postType })
        .from(posts)
        .where(eq(posts.id, translation.postId))
        .limit(1);
      const [existing] = await tx
        .select()
        .from(postTranslations)
        .where(and(
          eq(postTranslations.postId, translation.postId),
          eq(postTranslations.locale, translation.locale as any),
        ))
        .for("update")
        .limit(1);

      const translationFields = [
        "locale",
        "title",
        "subtitle",
        "excerpt",
        "content",
        "seoTitle",
        "seoDescription",
        "seoKeywords",
      ] as const;
      const translationChanged = !existing ||
        translationFields.some((field) => {
          const existingValue = existing?.[field] ?? null;
          const nextValue = translation[field] ?? null;
          return field === "seoKeywords"
            ? JSON.stringify(existingValue) !== JSON.stringify(nextValue)
            : existingValue !== nextValue;
        });
      const changedAt = new Date();
      let savedTranslation: PostTranslation;

      if (existing) {
        [savedTranslation] = await tx
          .update(postTranslations)
          .set({ ...translation, updatedAt: changedAt })
          .where(eq(postTranslations.id, existing.id))
          .returning();
      } else {
        [savedTranslation] = await tx
          .insert(postTranslations)
          .values(translation)
          .returning();
      }

      if (post?.postType === "page" && changedBy && translationChanged) {
        const [actor] = await tx
          .select({ name: users.name })
          .from(users)
          .where(eq(users.id, changedBy))
          .limit(1);
        await tx.insert(postTranslationHistory).values({
          postId: translation.postId,
          locale: translation.locale,
          changedBy,
          changedByName: actor?.name || "알 수 없음",
          changedAt,
        });
      }

      return savedTranslation;
    });
  }

  async getPageTranslationHistory(
    filters: { postId?: string; limit?: number; offset?: number } = {},
  ): Promise<{ history: PageTranslationHistoryEntry[]; total: number }> {
    const limit = boundedPageSize(filters.limit, MAX_ADMIN_COLLECTION_PAGE_SIZE);
    const offset = boundedOffset(filters.offset);
    const conditions = [
      eq(posts.postType, "page"),
      ...(filters.postId ? [eq(postTranslationHistory.postId, filters.postId)] : []),
    ];

    const [totalResult, history] = await Promise.all([
      db
        .select({ count: count() })
        .from(postTranslationHistory)
        .innerJoin(posts, eq(postTranslationHistory.postId, posts.id))
        .where(and(...conditions)),
      db
        .select({
          id: postTranslationHistory.id,
          postId: postTranslationHistory.postId,
          postSlug: posts.slug,
          locale: postTranslationHistory.locale,
          changedBy: postTranslationHistory.changedBy,
          changedByName: postTranslationHistory.changedByName,
          changedAt: postTranslationHistory.changedAt,
        })
        .from(postTranslationHistory)
        .innerJoin(posts, eq(postTranslationHistory.postId, posts.id))
        .where(and(...conditions))
        .orderBy(desc(postTranslationHistory.changedAt), desc(postTranslationHistory.id))
        .limit(limit)
        .offset(offset),
    ]);

    return {
      history,
      total: Number(totalResult[0]?.count ?? 0),
    };
  }

  // Post Meta
  async getPostMeta(
    postId: string,
    key: string,
    access: PostAccessContext = publicPostAccess,
  ): Promise<PostMeta | undefined> {
    const post = await this.getPost(postId);
    if (!post) return undefined;
    const managementRead = access.isAdmin || canManagePostType(access, post.postType);
    if (!isMetaKeyForPostType(post.postType, key) && !managementRead) {
      throw new PostMetaValidationError(`Metadata key is not valid for ${post.postType}: ${key}`);
    }
    if (!canExposeMetaKey(post.postType, key, managementRead)) {
      return undefined;
    }
    const [meta] = await db
      .select()
      .from(postMeta)
      .where(and(
        eq(postMeta.postId, postId),
        eq(postMeta.key, key)
      ));
    if (!meta) return undefined;
    if (managementRead || isValidStoredPostMeta(post.postType, meta)) return meta;
    return undefined;
  }

  async getPostMetaAll(
    postId: string,
    access: PostAccessContext = publicPostAccess,
  ): Promise<PostMeta[]> {
    const post = await this.getPost(postId);
    if (!post) return [];
    const meta = await db.select().from(postMeta).where(eq(postMeta.postId, postId));
    const managementRead = access.isAdmin || canManagePostType(access, post.postType);
    return meta.filter((item) =>
      canExposeMetaKey(post.postType, item.key, managementRead) &&
      (managementRead || isValidStoredPostMeta(post.postType, item)),
    );
  }

  async setPostMeta(postId: string, key: string, value: any): Promise<PostMeta> {
    const post = await this.getPost(postId);
    if (!post) throw new PostMetaValidationError("Post not found");
    validatePostMetaValue(post.postType, key, value);
    const existing = await db
      .select()
      .from(postMeta)
      .where(and(eq(postMeta.postId, postId), eq(postMeta.key, key)))
      .then(([meta]) => meta);
    
    const metaValue = {
      ...getPostMetaValueColumns(value),
      updatedAt: new Date(),
    };

    if (existing) {
      const [updated] = await db
        .update(postMeta)
        .set(metaValue)
        .where(eq(postMeta.id, existing.id))
        .returning();
      return updated;
    }

    const [created] = await db
      .insert(postMeta)
      .values({
        postId,
        key,
        ...metaValue,
      } as any)
      .returning();
    return created;
  }

  async markResourceAclSynchronized(postId: string, marker: string): Promise<void> {
    await this.setPostMeta(postId, RESOURCE_ACL_SYNC_META_KEY, marker);
  }

  async deletePostMeta(postId: string, key: string): Promise<void> {
    await db.delete(postMeta).where(and(
      eq(postMeta.postId, postId),
      eq(postMeta.key, key)
    ));
  }

  async incrementPostMetaNumber(postId: string, key: string, amount: number = 1): Promise<number> {
    const post = await this.getPost(postId);
    if (!post) throw new PostMetaValidationError("Post not found");
    if (!Number.isInteger(amount) || !Number.isFinite(amount)) {
      throw new PostMetaValidationError("Increment amount must be an integer");
    }
    validatePostMetaValue(post.postType, key, amount);
    const existing = await db
      .select()
      .from(postMeta)
      .where(and(eq(postMeta.postId, postId), eq(postMeta.key, key)))
      .then(([meta]) => meta);
    
    if (existing && existing.valueNumber !== null) {
      const newValue = existing.valueNumber + amount;
      await db
        .update(postMeta)
        .set({ 
          valueNumber: newValue,
          updatedAt: new Date(),
        })
        .where(eq(postMeta.id, existing.id));
      return newValue;
    } else {
      await this.setPostMeta(postId, key, amount);
      return amount;
    }
  }


  async getAdminDashboardSnapshot(
    access: PostAccessContext,
    now = new Date(),
  ): Promise<AdminDashboardSnapshot> {
    const [
      userStatusCounts,
      memberStatusCounts,
      inquiryStatusCounts,
      newsResult,
      newsDraftResult,
      eventResult,
      eventDraftResult,
      resourceResult,
      resourceDraftResult,
      pageResult,
      pageDraftResult,
      recentInquiries,
      eventPosts,
    ] = await Promise.all([
      db
        .select({ status: users.isActive, count: count() })
        .from(users)
        .groupBy(users.isActive),
      db
        .select({ status: members.membershipStatus, count: count() })
        .from(members)
        .groupBy(members.membershipStatus),
      db
        .select({ status: inquiries.status, count: count() })
        .from(inquiries)
        .groupBy(inquiries.status),
      // Post totals deliberately use the existing access-aware helper so
      // dashboard counts cannot drift from administrator post visibility.
      this.getPosts({ postType: "news", limit: 1, access }),
      this.getPosts({ postType: "news", status: "draft", limit: 1, access }),
      this.getPosts({ postType: "event", limit: 1, access }),
      this.getPosts({ postType: "event", status: "draft", limit: 1, access }),
      this.getPosts({ postType: "resource", limit: 1, access }),
      this.getPosts({ postType: "resource", status: "draft", limit: 1, access }),
      this.getPosts({ postType: "page", limit: 1, access }),
      this.getPosts({ postType: "page", status: "draft", limit: 1, access }),
      db
        .select({
          id: inquiries.id,
          subject: inquiries.subject,
          category: inquiries.category,
          status: inquiries.status,
          createdAt: inquiries.createdAt,
        })
        .from(inquiries)
        .orderBy(desc(inquiries.createdAt), desc(inquiries.id))
        .limit(5),
      this.getPosts({
        postType: "event",
        upcoming: true,
        compact: true,
        limit: MAX_POST_PAGE_SIZE,
        access,
      }),
    ]);

    const getGroupedCount = <T extends string | boolean>(
      rows: Array<{ status: T; count: number }>,
      status: T,
    ) => Number(rows.find((row) => row.status === status)?.count ?? 0);
    const totalUsers = userStatusCounts.reduce((total, row) => total + Number(row.count), 0);
    const activeUsers = getGroupedCount(userStatusCounts, true);
    const inactiveUsers = getGroupedCount(userStatusCounts, false);
    const totalMembers = memberStatusCounts.reduce((total, row) => total + Number(row.count), 0);
    const activeMembers = getGroupedCount(memberStatusCounts, "active");
    const pendingMembers = getGroupedCount(memberStatusCounts, "pending");
    const inactiveMembers = getGroupedCount(memberStatusCounts, "inactive");
    const totalInquiries = inquiryStatusCounts.reduce((total, row) => total + Number(row.count), 0);
    const unresolvedInquiries = inquiryStatusCounts
      .filter(({ status }) => status !== "resolved")
      .reduce((total, row) => total + Number(row.count), 0);
    const totalNews = Number(newsResult.total);
    const totalEvents = Number(eventResult.total);
    const totalContent = totalNews + totalEvents +
      Number(resourceResult.total) + Number(pageResult.total);
    const unpublishedNews = Number(newsDraftResult.total);
    const unpublishedEvents = Number(eventDraftResult.total);
    const unpublishedContent = unpublishedNews + unpublishedEvents +
      Number(resourceDraftResult.total) + Number(pageDraftResult.total);

    const getEventMeta = (post: PostWithTranslations, key: string): unknown => {
      const meta = post.meta.find((item) => item.key === key);
      return meta ? getStoredPostMetaValue(meta) : undefined;
    };
    const getTitle = (post: PostWithTranslations): string => {
      const translation = post.translations.find(
        (item) => item.locale === post.primaryLocale,
      ) || post.translations[0];
      return translation?.title || post.slug;
    };
    const upcomingEventRows = eventPosts.posts
      .map((post) => {
        const eventDate = getEventMeta(post, "event.eventDate") ??
          getEventMeta(post, "event.date");
        if (!(eventDate instanceof Date) && typeof eventDate !== "string") return null;
        const parsedDate = parseEventDateTime(eventDate);
        const eventEndDate = getEventMeta(post, "event.endDate");
        const parsedEndDate = parseEventDateTime(eventEndDate);
        const relevantUntil = parsedEndDate || parsedDate;
        if (!parsedDate || !relevantUntil || relevantUntil < now) return null;
        const location = getEventMeta(post, "event.location");
        return {
          id: post.id,
          title: getTitle(post),
          status: post.status,
          eventDate: parsedDate.toISOString(),
          location: typeof location === "string" ? location : null,
        };
      })
      .filter((event): event is NonNullable<typeof event> => event !== null)
      .sort((a, b) => a.eventDate.localeCompare(b.eventDate) || a.id.localeCompare(b.id))
      .slice(0, 5);

    return {
      stats: {
        totalMembers,
        totalEvents,
        totalNews,
        totalInquiries,
        totalUsers,
        activeUsers,
        inactiveUsers,
        activeMembers,
        pendingMembers,
        inactiveMembers,
        unpublishedNews,
        unpublishedEvents,
        totalContent,
        unpublishedContent,
        upcomingEvents: Number(eventPosts.total),
        unresolvedInquiries,
      },
      recentInquiries: recentInquiries.map((inquiry) => ({
        ...inquiry,
        createdAt: inquiry.createdAt.toISOString(),
      })),
      upcomingEvents: upcomingEventRows,
    };
  }

}
