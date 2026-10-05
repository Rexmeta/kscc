import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/contexts/LanguageContext';
import { fetchJson } from '@/lib/queryClient';
import type { Language } from '@/lib/i18n';
import { localizePolicyEffectiveDate, selectPolicyContent } from '@shared/policyContent';

interface PublishedPrivacyPolicy {
  version: string;
  effectiveDate: string;
  title: string;
  content: string;
  contentEn?: string | null;
  contentZh?: string | null;
  publishedAt: string;
}

const labels: Record<Language, {
  title: string;
  subtitle: string;
  back: string;
  version: string;
  effectiveDate: string;
  loading: string;
  loadError: string;
  retry: string;
  translationNotice: string;
  fallbackNotice: string;
}> = {
  ko: {
    title: '개인정보처리방침',
    subtitle: '게시 버전 · 한국어 원문',
    back: '홈으로 돌아가기',
    version: '정책 버전',
    effectiveDate: '시행일',
    loading: '개인정보처리방침을 불러오는 중...',
    loadError: '개인정보처리방침을 불러오지 못했습니다.',
    retry: '다시 시도',
    translationNotice: '',
    fallbackNotice: '',
  },
  en: {
    title: 'Privacy Policy',
    subtitle: 'Reference translation · Korean original controls',
    back: 'Back to home',
    version: 'Policy version',
    effectiveDate: 'Effective date',
    loading: 'Loading the privacy policy...',
    loadError: 'The privacy policy could not be loaded.',
    retry: 'Retry',
    translationNotice: 'English text is a reference translation. The Korean original is authoritative.',
    fallbackNotice: 'An English translation is not available for this version. The Korean original is shown.',
  },
  zh: {
    title: '隐私政策',
    subtitle: '参考译文 · 以韩文原文为准',
    back: '返回首页',
    version: '政策版本',
    effectiveDate: '生效日期',
    loading: '正在加载隐私政策...',
    loadError: '无法加载隐私政策。',
    retry: '重试',
    translationNotice: '中文内容仅供参考，韩文原文为准。',
    fallbackNotice: '此版本暂无中文译文，现显示韩文原文。',
  },
};

function usePublishedPrivacyPolicy() {
  return useQuery<PublishedPrivacyPolicy>({
    queryKey: ['/api/policies/privacy'],
    queryFn: ({ signal }) => fetchJson('/api/policies/privacy', { signal }),
    retry: false,
  });
}

export function PrivacyPolicyContent() {
  const { language } = useLanguage();
  const copy = labels[language];
  const policyQuery = usePublishedPrivacyPolicy();

  if (policyQuery.isLoading) {
    return <p className="py-8 text-center text-muted-foreground">{copy.loading}</p>;
  }
  if (policyQuery.isError || !policyQuery.data) {
    return (
      <div className="flex flex-wrap items-center justify-center gap-3 py-8" role="alert">
        <p className="text-destructive">{copy.loadError}</p>
        <Button type="button" variant="outline" onClick={() => policyQuery.refetch()}>
          {copy.retry}
        </Button>
      </div>
    );
  }

  const selectedContent = selectPolicyContent(language, policyQuery.data);

  return (
    <article className="max-w-none space-y-6 text-foreground" data-testid="privacy-policy-document">
      <div className="rounded-lg border border-border bg-muted/40 p-4 text-sm">
        <div className="flex flex-wrap gap-x-6 gap-y-1 font-medium">
          <span>{copy.version}: {policyQuery.data.version}</span>
          <span>{copy.effectiveDate}: {localizePolicyEffectiveDate(language, policyQuery.data.effectiveDate)}</span>
        </div>
      </div>
      {selectedContent.isReferenceTranslation && (
        <p className="text-sm text-muted-foreground" role="note" data-testid="privacy-policy-translation-notice">
          {copy.translationNotice}
        </p>
      )}
      {selectedContent.isKoreanFallback && (
        <p className="text-sm text-muted-foreground" role="note" data-testid="privacy-policy-translation-fallback">
          {copy.fallbackNotice}
        </p>
      )}
      <pre
        className="overflow-x-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-card p-5 font-sans text-sm leading-7 text-foreground"
        data-testid="privacy-policy-content"
      >
        {selectedContent.content}
      </pre>
    </article>
  );
}

export default function PrivacyPage() {
  const { language } = useLanguage();
  const copy = labels[language];

  return (
    <div className="min-h-screen bg-background">
      <section className="page-banner bg-muted">
        <div className="container">
          <div className="text-center">
            <h1 className="mb-2 text-2xl font-bold text-foreground sm:mb-4 sm:text-4xl">{copy.title}</h1>
            <p className="text-sm text-muted-foreground sm:text-lg">{copy.subtitle}</p>
          </div>
        </div>
      </section>

      <section className="py-10 sm:py-16">
        <div className="container max-w-4xl">
          <div className="mb-8">
            <Link href="/">
              <Button variant="outline" size="sm">
                <ArrowLeft className="mr-2 h-4 w-4" />
                {copy.back}
              </Button>
            </Link>
          </div>
          <PrivacyPolicyContent />
        </div>
      </section>
    </div>
  );
}