import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import type { PostMeta, PostWithTranslations } from '@shared/schema';
import ResourceHubView, {
  type ResourcePost,
  type ResourceTopic,
} from '@/components/resources/ResourceHubView';
import { Seo } from '@/components/Seo';
import { useAuth } from '@/hooks/useAuth';
import { useLanguage } from '@/contexts/LanguageContext';
import { useToast } from '@/hooks/use-toast';
import { fetchJson, queryKeys } from '@/lib/queryClient';
import { getApplicationStatus } from '@shared/resourceCenter';

const TOPIC_PATHS: Record<Exclude<ResourceTopic, 'all'>, string> = {
  regions: 'regions',
  industries: 'industries',
  trade: 'trade',
  support: 'support',
  library: 'library',
};
const PATH_TOPICS = Object.fromEntries(
  Object.entries(TOPIC_PATHS).map(([topic, path]) => [path, topic]),
) as Record<string, Exclude<ResourceTopic, 'all'>>;
const TOPIC_TYPES: Record<Exclude<ResourceTopic, 'all'>, string[]> = {
  regions: ['region'],
  industries: ['industry', 'article'],
  trade: ['guide'],
  support: ['policy'],
  library: ['document'],
};
const PAGE_SIZE = 12;

function metaValue(meta: PostMeta[] | undefined, key: string): string | null {
  const item = meta?.find((value) => value.key === key);
  const value = item?.valueText ?? item?.value;
  return typeof value === 'string' ? value : null;
}

const CHINESE_SOURCE_NAMES: Record<string, string> = {
  '쓰촨성 통계국·국가통계국 쓰촨조사총대': '四川省统计局、国家统计局四川调查总队',
  '충칭시 통계국·국가통계국 충칭조사총대': '重庆市统计局、国家统计局重庆调查总队',
  '쓰촨성 통계국 및 각 지방정부': '四川省统计局及各地方政府',
  '충칭시 경제정보위원회·충칭시 통계국': '重庆市经济和信息化委员会、重庆市统计局',
  '충칭시 통계국': '重庆市统计局',
  '쓰촨성 통계국·충칭시 통계국': '四川省统计局、重庆市统计局',
};

function localizedSourceName(sourceName: string | null, language: string): string | null {
  if (!sourceName || language !== 'zh') return sourceName;
  return CHINESE_SOURCE_NAMES[sourceName] || sourceName;
}

function resourceStatus(post: PostWithTranslations, language: string): string | null {
  const existing = metaValue(post.meta, 'resource.status');
  const startAt = metaValue(post.meta, 'resource.applicationStartAt');
  const endAt = metaValue(post.meta, 'resource.applicationEndAt');
  const status = getApplicationStatus(startAt, endAt);
  if (status === 'undated') return existing;
  if (status === 'unknown') return language === 'zh' ? '待核实' : language === 'en' ? 'Needs verification' : '확인 필요';
  if (status === 'closed') return language === 'zh' ? '已截止' : language === 'en' ? 'Closed' : '마감';
  if (status === 'upcoming') return language === 'zh' ? '即将开始' : language === 'en' ? 'Upcoming' : '접수 예정';
  return language === 'zh' ? '申请中' : language === 'en' ? 'Open' : '접수 중';
}

function toResourcePost(post: PostWithTranslations, language: string): ResourcePost {
  const translation = post.translations?.find((item) => item.locale === language)
    || post.translations?.find((item) => item.locale === post.primaryLocale)
    || post.translations?.[0];
  return {
    id: post.id,
    slug: post.slug,
    title: translation?.title || post.slug,
    excerpt: translation?.excerpt,
    content: translation?.content
      ?.replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|li|h[1-6])\s*>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .trim(),
    contentType: metaValue(post.meta, 'resource.contentType') || metaValue(post.meta, 'resource.category'),
    region: metaValue(post.meta, 'resource.region'),
    industry: metaValue(post.meta, 'resource.industry'),
    tags: Array.isArray(post.tags) ? post.tags.filter((tag): tag is string => typeof tag === 'string') : [],
    publishedAt: post.publishedAt?.toString() || null,
    sourceName: localizedSourceName(metaValue(post.meta, 'resource.sourceName'), language),
    sourceUrl: metaValue(post.meta, 'resource.sourceUrl'),
    sourcePublishedAt: metaValue(post.meta, 'resource.sourcePublishedAt'),
    dataAsOf: metaValue(post.meta, 'resource.dataAsOf'),
    lastVerifiedAt: metaValue(post.meta, 'resource.lastVerifiedAt'),
    applicationStartAt: metaValue(post.meta, 'resource.applicationStartAt'),
    applicationEndAt: metaValue(post.meta, 'resource.applicationEndAt'),
    resourceStatus: resourceStatus(post, language),
    externalUrl: metaValue(post.meta, 'resource.externalUrl'),
    fileUrl: metaValue(post.meta, 'resource.fileUrl'),
    visibility: post.visibility,
  };
}

export default function ResourcesPage() {
  const [location, setLocation] = useLocation();
  const { isAuthenticated, isAdmin } = useAuth();
  const { language } = useLanguage();
  const { toast } = useToast();
  const [search, setSearch] = useState('');
  const [region, setRegion] = useState('');
  const [industry, setIndustry] = useState('');
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);

  const pathname = location.split('?')[0].replace(/\/+$/, '') || '/resources';
  let segment = '';
  if (pathname.startsWith('/resources/')) {
    try {
      segment = decodeURIComponent(pathname.slice('/resources/'.length));
    } catch {
      segment = '';
    }
  }
  const topic = PATH_TOPICS[segment];
  const isDetail = Boolean(segment && !topic);
  const activeTopic: ResourceTopic = topic || 'all';
  const mode = isDetail ? 'detail' : topic ? 'list' : 'home';
  const topicTypes = topic ? TOPIC_TYPES[topic] : [];
  const selectedType = type || (topicTypes.length === 1 ? topicTypes[0] : '');

  useEffect(() => {
    setPage(1);
    setRegion('');
    setIndustry('');
    setType('');
  }, [pathname]);

  const listParams = useMemo(() => {
    const params = new URLSearchParams({
      postType: 'resource',
      status: 'published',
      limit: String(PAGE_SIZE),
      offset: String((page - 1) * PAGE_SIZE),
      locale: language,
      compact: 'true',
    });
    if (search.trim()) params.set('search', search.trim());
    if (region) params.set('region', region);
    if (industry) params.set('industry', industry);
    if (selectedType) params.set('resourceType', selectedType);
    return params.toString();
  }, [industry, language, page, region, search, selectedType]);

  const listQuery = useQuery({
    queryKey: queryKeys.posts.list({ resourceHub: listParams }),
    queryFn: ({ signal }) => fetchJson<{ posts: PostWithTranslations[]; total: number }>(
      `/api/posts?${listParams}`,
      { signal },
    ),
    enabled: !isDetail,
    staleTime: 60_000,
  });

  const filterOptionsQuery = useQuery({
    queryKey: ['/api/posts/resource/filter-options'],
    queryFn: ({ signal }) => fetchJson<{ regions: string[]; industries: string[]; types: string[] }>(
      '/api/posts/resource/filter-options',
      { signal },
    ),
    enabled: !isDetail,
    staleTime: 5 * 60_000,
  });

  const detailQuery = useQuery({
    queryKey: ['/api/posts/slug', segment, language],
    queryFn: ({ signal }) => fetchJson<PostWithTranslations>(
      `/api/posts/slug/${encodeURIComponent(segment)}?locale=${language}`,
      { signal },
    ),
    enabled: isDetail,
    staleTime: 60_000,
  });

  const listPosts = (listQuery.data?.posts || []).map((post) => toResourcePost(post, language));
  const detailPost = detailQuery.data ? toResourcePost(detailQuery.data, language) : null;
  const posts = isDetail ? (detailPost ? [detailPost] : []) : listPosts;

  const handleTopicChange = (nextTopic: ResourceTopic) => {
    setPage(1);
    setSearch('');
    setRegion('');
    setIndustry('');
    setType('');
    setLocation(nextTopic === 'all' ? '/resources' : `/resources/${TOPIC_PATHS[nextTopic]}`);
  };

  const handleOpenPost = (post: ResourcePost) => {
    setLocation(`/resources/${encodeURIComponent(post.slug)}`);
  };

  const handleDownload = async (post: ResourcePost) => {
    const allowed = post.visibility === 'public'
      || (post.visibility === 'members' && isAuthenticated)
      || (post.visibility === 'premium' && isAdmin);
    if (!allowed) {
      toast({
        title: language === 'en' ? 'Sign-in required' : language === 'zh' ? '需要登录' : '로그인이 필요합니다',
        description: language === 'en'
          ? 'This file is available to eligible members.'
          : language === 'zh' ? '此文件仅对符合条件的会员开放。' : '해당 파일은 권한이 있는 회원만 이용할 수 있습니다.',
        variant: 'destructive',
      });
      return;
    }
    if (!post.fileUrl) return;
    try {
      const response = await fetch(post.fileUrl, { credentials: 'include' });
      if (!response.ok) throw new Error('download_failed');
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = post.title;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
    } catch {
      toast({
        title: language === 'en' ? 'Download failed' : language === 'zh' ? '下载失败' : '다운로드 실패',
        description: language === 'en' ? 'Check your access and try again.' : language === 'zh' ? '请确认访问权限后重试。' : '접근 권한을 확인하고 다시 시도해 주세요.',
        variant: 'destructive',
      });
    }
  };

  const pageTitle = detailPost?.title;
  const pageDescription = detailPost?.excerpt || undefined;
  const detailLocales = detailQuery.data?.translations?.map((translation) => translation.locale as 'ko' | 'en' | 'zh');

  return (
    <>
      <Seo
        page="resources"
        title={pageTitle ? `${pageTitle} | KSCC` : undefined}
        description={pageDescription}
        canonicalPath={pathname}
        noIndex={isDetail && (!detailQuery.data || detailQuery.isError || detailQuery.data.visibility !== 'public')}
        alternateLanguages={detailLocales}
      />
      <ResourceHubView
        language={language}
        activeTopic={activeTopic}
        mode={mode}
        posts={posts}
        total={isDetail ? (detailPost ? 1 : 0) : listQuery.data?.total || 0}
        page={page}
        totalPages={isDetail ? 1 : Math.ceil((listQuery.data?.total || 0) / PAGE_SIZE)}
        search={search}
        selectedRegion={region}
        selectedIndustry={industry}
        selectedType={selectedType}
        filterOptions={filterOptionsQuery.data || { regions: [], industries: [], types: [] }}
        loading={isDetail ? detailQuery.isLoading : listQuery.isLoading}
        error={isDetail ? detailQuery.isError : listQuery.isError}
        isAuthenticated={isAuthenticated}
        isAdmin={isAdmin}
        onTopicChange={handleTopicChange}
        onSearchChange={(value) => { setSearch(value); setPage(1); }}
        onRegionChange={(value) => { setRegion(value); setPage(1); }}
        onIndustryChange={(value) => { setIndustry(value); setPage(1); }}
        onTypeChange={(value) => { setType(value); setPage(1); }}
        onPageChange={setPage}
        onOpenPost={handleOpenPost}
        onDownload={(post) => { void handleDownload(post); }}
        onCreate={() => setLocation('/admin?tab=resources')}
        onRetry={() => { void (isDetail ? detailQuery.refetch() : listQuery.refetch()); }}
      />
    </>
  );
}
