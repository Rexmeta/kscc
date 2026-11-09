import type { PostWithTranslations, PostMeta, InsertPost, InsertPostTranslation, InsertPostMeta } from '@shared/schema';
import { NEWS_META_KEYS, EVENT_META_KEYS, RESOURCE_META_KEYS } from '@shared/postMetaKeys';
import { eventDateTimeLocalToDate, formatEventDateTimeLocal } from '@shared/eventDateTime';
import { nanoid } from 'nanoid';

// Utility to create slug from title
function createSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9가-힣]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .substring(0, 100);
}

// ============================================
// NEWS MAPPERS
// ============================================

export interface NewsFormData {
  title: string;
  excerpt: string;
  content: string;
  category: string;
  featuredImage?: string;
  images?: string[];
  videos?: string[];
  isPublished: boolean;
  publishedAt?: Date | string | null;
}

export function mapNewsFormToPost(formData: NewsFormData, _authorId: string): {
  post: Omit<InsertPost, 'id'>;
  translation: Omit<InsertPostTranslation, 'id' | 'postId'>;
  meta: Omit<InsertPostMeta, 'id' | 'postId'>[];
} {
  const slug = createSlug(formData.title);
  
  return {
    post: {
      postType: 'news',
      slug,
      primaryLocale: 'ko',
      status: formData.isPublished ? 'published' : 'draft',
      visibility: 'public',
      isFeatured: false,
      tags: [formData.category],
      // Preserve existing publishedAt when editing, or use current time for new published articles
      publishedAt: formData.isPublished 
        ? (formData.publishedAt ? new Date(formData.publishedAt) : new Date())
        : null,
      coverImage: formData.featuredImage || null,
    },
    translation: {
      locale: 'ko',
      title: formData.title,
      excerpt: formData.excerpt,
      content: formData.content,
    },
    meta: [
      {
        key: NEWS_META_KEYS.category,
        valueText: formData.category,
        valueNumber: null,
        valueBoolean: null,
        valueTimestamp: null,
        value: null,
      },
      ...(formData.images && formData.images.length > 0 ? [{
        key: NEWS_META_KEYS.images,
        valueText: null,
        valueNumber: null,
        valueBoolean: null,
        valueTimestamp: null,
        value: formData.images,
      }] : []),
      ...(formData.videos && formData.videos.length > 0 ? [{
        key: NEWS_META_KEYS.videos,
        valueText: null,
        valueNumber: null,
        valueBoolean: null,
        valueTimestamp: null,
        value: formData.videos,
      }] : []),
    ],
  };
}

export function mapPostToNewsForm(post: PostWithTranslations): NewsFormData {
  const translation = post.translations?.find(t => t.locale === 'ko') || post.translations?.[0];
  const meta = post.meta || [];
  
  const getMetaValue = (key: string): any => {
    const item = meta.find(m => m.key === key);
    if (!item) return null;
    return item.valueText || item.valueNumber || item.valueBoolean || item.valueTimestamp || item.value || null;
  };
  
  const category = getMetaValue(NEWS_META_KEYS.category) || (Array.isArray(post.tags) ? post.tags[0] : null) || '';
  
  return {
    title: translation?.title || post.slug,
    excerpt: translation?.excerpt || '',
    content: translation?.content || '',
    category,
    featuredImage: post.coverImage || '',
    images: getMetaValue(NEWS_META_KEYS.images) || [],
    videos: getMetaValue(NEWS_META_KEYS.videos) || [],
    isPublished: post.status === 'published',
    publishedAt: post.publishedAt,
  };
}

// ============================================
// EVENT MAPPERS
// ============================================

export interface EventFormData {
  title: string;
  description: string;
  content?: string;
  eventDate: string;
  endDate?: string;
  location: string;
  category: string;
  eventType: string;
  capacity?: number;
  fee?: number;
  registrationDeadline?: string;
  images?: string[];
  isPublic: boolean;
  isPublished: boolean;
  publishedAt?: Date | string | null;
}

export function mapEventFormToPost(formData: EventFormData, _authorId: string): {
  post: Omit<InsertPost, 'id'>;
  translation: Omit<InsertPostTranslation, 'id' | 'postId'>;
  meta: Omit<InsertPostMeta, 'id' | 'postId'>[];
} {
  const slug = createSlug(formData.title);
  
  return {
    post: {
      postType: 'event',
      slug,
      primaryLocale: 'ko',
      status: formData.isPublished ? 'published' : 'draft',
      visibility: formData.isPublic ? 'public' : 'members',
      isFeatured: false,
      tags: [formData.category],
      // Preserve existing publishedAt when editing, or use current time for new published events
      publishedAt: formData.isPublished 
        ? (formData.publishedAt ? new Date(formData.publishedAt) : new Date())
        : null,
    },
    translation: {
      locale: 'ko',
      title: formData.title,
      excerpt: formData.description,
      content: formData.content || '',
    },
    meta: [
      {
        key: EVENT_META_KEYS.eventDate,
        valueText: null,
        valueNumber: null,
        valueBoolean: null,
        valueTimestamp: eventDateTimeLocalToDate(formData.eventDate),
        value: null,
      },
      ...(formData.endDate ? [{
        key: EVENT_META_KEYS.endDate,
        valueText: null,
        valueNumber: null,
        valueBoolean: null,
        valueTimestamp: eventDateTimeLocalToDate(formData.endDate),
        value: null,
      }] : []),
      {
        key: EVENT_META_KEYS.location,
        valueText: formData.location,
        valueNumber: null,
        valueBoolean: null,
        valueTimestamp: null,
        value: null,
      },
      {
        key: EVENT_META_KEYS.category,
        valueText: formData.category,
        valueNumber: null,
        valueBoolean: null,
        valueTimestamp: null,
        value: null,
      },
      {
        key: EVENT_META_KEYS.eventType,
        valueText: formData.eventType,
        valueNumber: null,
        valueBoolean: null,
        valueTimestamp: null,
        value: null,
      },
      ...(formData.capacity ? [{
        key: EVENT_META_KEYS.capacity,
        valueText: null,
        valueNumber: formData.capacity,
        valueBoolean: null,
        valueTimestamp: null,
        value: null,
      }] : []),
      {
        key: EVENT_META_KEYS.fee,
        valueText: null,
        valueNumber: formData.fee || 0,
        valueBoolean: null,
        valueTimestamp: null,
        value: null,
      },
      ...(formData.registrationDeadline ? [{
        key: EVENT_META_KEYS.registrationDeadline,
        valueText: null,
        valueNumber: null,
        valueBoolean: null,
        valueTimestamp: eventDateTimeLocalToDate(formData.registrationDeadline),
        value: null,
      }] : []),
      ...(formData.images && formData.images.length > 0 ? [{
        key: EVENT_META_KEYS.images,
        valueText: null,
        valueNumber: null,
        valueBoolean: null,
        valueTimestamp: null,
        value: formData.images,
      }] : []),
    ],
  };
}

export function mapPostToEventForm(post: PostWithTranslations): EventFormData {
  const translation = post.translations?.find(t => t.locale === 'ko') || post.translations?.[0];
  const meta = post.meta || [];
  
  const getMetaValue = (key: string): any => {
    const item = meta.find(m => m.key === key);
    if (!item) return null;
    return item.valueText || item.valueNumber || item.valueBoolean || item.valueTimestamp || item.value || null;
  };
  
  return {
    title: translation?.title || post.slug,
    description: translation?.excerpt || '',
    content: translation?.content || '',
    eventDate: formatEventDateTimeLocal(getMetaValue(EVENT_META_KEYS.eventDate)),
    endDate: formatEventDateTimeLocal(getMetaValue(EVENT_META_KEYS.endDate)) || undefined,
    location: getMetaValue(EVENT_META_KEYS.location) || '',
    category: getMetaValue(EVENT_META_KEYS.category) || (Array.isArray(post.tags) ? post.tags[0] : null) || '',
    eventType: getMetaValue(EVENT_META_KEYS.eventType) || 'offline',
    capacity: getMetaValue(EVENT_META_KEYS.capacity) || undefined,
    fee: parseInt(getMetaValue(EVENT_META_KEYS.fee) || '0'),
    registrationDeadline: formatEventDateTimeLocal(getMetaValue(EVENT_META_KEYS.registrationDeadline)) || undefined,
    images: getMetaValue(EVENT_META_KEYS.images) || [],
    isPublic: post.visibility === 'public',
    isPublished: post.status === 'published',
    publishedAt: post.publishedAt,
  };
}

// ============================================
// RESOURCE MAPPERS
// ============================================

export interface ResourceFormData {
  title: string;
  excerpt?: string;
  content?: string;
  titleZh?: string;
  excerptZh?: string;
  contentZh?: string;
  category: string;
  contentType: 'region' | 'industry' | 'guide' | 'policy' | 'document' | 'article';
  region?: string;
  industry?: string;
  sourceName?: string;
  sourceUrl?: string;
  sourcePublishedAt?: string;
  dataAsOf?: string;
  lastVerifiedAt?: string;
  reviewDueAt?: string;
  applicationStartAt?: string;
  applicationEndAt?: string;
  resourceStatus?: string;
  reviewStatus?: 'pending' | 'approved' | 'changes_requested';
  externalUrl?: string;
  documentKind?: string;
  documentLanguage?: string;
  version?: string;
  tags?: string[];
  fileUrl?: string;
  visibility: 'public' | 'members' | 'premium';
  isPublished: boolean;
}

export function mapResourceFormToPost(formData: ResourceFormData, _authorId: string, fileUrl?: string): {
  post: Omit<InsertPost, 'id'>;
  translation: Omit<InsertPostTranslation, 'id' | 'postId'>;
  meta: Omit<InsertPostMeta, 'id' | 'postId'>[];
  chineseTranslation?: Omit<InsertPostTranslation, 'id' | 'postId'>;
} {
  const slug = createSlug(formData.title);
  const finalFileUrl = fileUrl || formData.fileUrl || '';
  const optionalMeta: Array<[string, string | undefined]> = [
    ['region', formData.region],
    ['industry', formData.industry],
    ['sourceName', formData.sourceName],
    ['sourceUrl', formData.sourceUrl],
    ['sourcePublishedAt', formData.sourcePublishedAt],
    ['dataAsOf', formData.dataAsOf],
    ['lastVerifiedAt', formData.lastVerifiedAt],
    ['reviewDueAt', formData.reviewDueAt],
    ['applicationStartAt', formData.applicationStartAt],
    ['applicationEndAt', formData.applicationEndAt],
    ['status', formData.resourceStatus],
    ['reviewStatus', formData.reviewStatus || 'pending'],
    ['externalUrl', formData.externalUrl],
    ['documentKind', formData.documentKind],
    ['documentLanguage', formData.documentLanguage],
    ['version', formData.version],
  ];
  
  return {
    post: {
      postType: 'resource',
      slug,
      primaryLocale: 'ko',
      status: formData.isPublished ? 'published' : 'draft',
      visibility: formData.visibility,
      isFeatured: false,
      tags: Array.from(new Set([formData.category, ...(formData.tags || [])])),
      publishedAt: formData.isPublished ? new Date() : null,
    },
    translation: {
      locale: 'ko',
      title: formData.title,
      excerpt: formData.excerpt || '',
      content: formData.content || '',
    },
    meta: [
      {
        key: RESOURCE_META_KEYS.category,
        valueText: formData.category,
        valueNumber: null,
        valueBoolean: null,
        valueTimestamp: null,
        value: null,
      },
      ...(finalFileUrl ? [{
        key: RESOURCE_META_KEYS.fileUrl,
        valueText: finalFileUrl,
        valueNumber: null,
        valueBoolean: null,
        valueTimestamp: null,
        value: null,
      }] : []),
      { key: RESOURCE_META_KEYS.contentType, valueText: formData.contentType },
      ...optionalMeta
        .filter(([, value]) => Boolean(value?.trim()))
        .map(([key, value]) => ({
          key: `resource.${key}`,
          valueText: value!.trim(),
        })),
    ],
    ...(formData.titleZh?.trim() ? {
      chineseTranslation: {
        locale: 'zh',
        title: formData.titleZh.trim(),
        excerpt: formData.excerptZh?.trim() || '',
        content: formData.contentZh || '',
      },
    } : {}),
  };
}

export function mapPostToResourceForm(post: PostWithTranslations): ResourceFormData {
  const translation = post.translations?.find(t => t.locale === 'ko') || post.translations?.[0];
  const categoryMeta = post.meta?.find(meta => meta.key === RESOURCE_META_KEYS.category);
  const fileUrlMeta = post.meta?.find(meta => meta.key === 'resource.fileUrl');
  const getValue = (key: string) => {
    const item = post.meta?.find(meta => meta.key === key);
    return item?.valueText || (typeof item?.value === 'string' ? item.value : '') || '';
  };
  const chineseTranslation = post.translations?.find((translation) => translation.locale === 'zh');
  
  return {
    title: translation?.title || post.slug,
    excerpt: translation?.excerpt || '',
    content: translation?.content || '',
    titleZh: chineseTranslation?.title || '',
    excerptZh: chineseTranslation?.excerpt || '',
    contentZh: chineseTranslation?.content || '',
    category: categoryMeta?.valueText ||
      (typeof categoryMeta?.value === 'string' ? categoryMeta.value : '') ||
      (Array.isArray(post.tags) ? post.tags[0] : '') || '',
    contentType: (getValue(RESOURCE_META_KEYS.contentType) as ResourceFormData['contentType']) || 'document',
    region: getValue(RESOURCE_META_KEYS.region),
    industry: getValue(RESOURCE_META_KEYS.industry),
    sourceName: getValue(RESOURCE_META_KEYS.sourceName),
    sourceUrl: getValue(RESOURCE_META_KEYS.sourceUrl),
    sourcePublishedAt: getValue(RESOURCE_META_KEYS.sourcePublishedAt),
    dataAsOf: getValue(RESOURCE_META_KEYS.dataAsOf),
    lastVerifiedAt: getValue(RESOURCE_META_KEYS.lastVerifiedAt),
    reviewDueAt: getValue(RESOURCE_META_KEYS.reviewDueAt),
    applicationStartAt: getValue(RESOURCE_META_KEYS.applicationStartAt),
    applicationEndAt: getValue(RESOURCE_META_KEYS.applicationEndAt),
    resourceStatus: getValue(RESOURCE_META_KEYS.resourceStatus),
    reviewStatus: (getValue(RESOURCE_META_KEYS.reviewStatus) as ResourceFormData['reviewStatus']) || 'pending',
    externalUrl: getValue(RESOURCE_META_KEYS.externalUrl),
    documentKind: getValue(RESOURCE_META_KEYS.documentKind),
    documentLanguage: getValue(RESOURCE_META_KEYS.documentLanguage),
    version: getValue(RESOURCE_META_KEYS.version),
    tags: (Array.isArray(post.tags) ? post.tags : []) || [],
    fileUrl: fileUrlMeta?.valueText || (typeof fileUrlMeta?.value === 'string' ? fileUrlMeta.value : ''),
    visibility: post.visibility === 'members' || post.visibility === 'premium' ? post.visibility : 'public',
    isPublished: post.status === 'published',
  };
}
