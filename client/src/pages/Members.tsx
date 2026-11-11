import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useRoute } from 'wouter';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Search, RefreshCw, Plus, ArrowLeft, ArrowUpRight, FileText, MapPin } from 'lucide-react';
import { t } from '@/lib/i18n';
import type { PublicMemberDto } from '@shared/schema';
import MemberCard from '@/components/MemberCard';
import { useAuth } from '@/hooks/useAuth';
import { queryKeys } from '@/lib/queryClient';
import { fetchJson } from '@/lib/queryClient';
import { QueryState } from '@/components/QueryState';
import { PagePagination } from '@/components/PagePagination';
import { useLanguage } from '@/contexts/LanguageContext';

function MemberDetail({ member }: { member: PublicMemberDto }) {
  const { language } = useLanguage();
  const name = language === 'en'
    ? member.companyNameEn || member.companyName
    : language === 'zh'
      ? member.companyNameZh || member.companyName
      : member.companyName;
  const description = language === 'en'
    ? member.descriptionEn || member.description
    : language === 'zh'
      ? member.descriptionZh || member.description
      : member.description;
  const brochure = (label: string, url: string | null, fileName: string | null) => url ? (
    <a
      key={label}
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center justify-between gap-3 rounded-lg border p-4 transition-colors hover:border-primary/40 hover:bg-muted/40"
    >
      <span className="flex min-w-0 items-center gap-3">
        <FileText className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        <span className="min-w-0">
          <span className="block text-sm font-medium">{label}</span>
          <span className="block truncate text-xs text-muted-foreground">{fileName || label}</span>
        </span>
      </span>
      <ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </a>
  ) : null;

  return (
    <div className="min-h-screen bg-background">
      <section className="border-b border-border/70 bg-muted/40">
        <div className="container py-8 md:py-12">
          <Link href="/members" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-primary">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            회원사 디렉토리
          </Link>
          <div className="mt-8 flex flex-col gap-6 sm:flex-row sm:items-center">
            <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border bg-card">
              {member.logo
                ? <img src={member.logo} alt={`${name} 로고`} className="h-full w-full object-contain" />
                : <span className="text-2xl font-bold text-primary">{name.slice(0, 1)}</span>}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-primary">{member.industry}</p>
              <h1 className="mt-1 text-3xl font-bold tracking-tight md:text-5xl">{name}</h1>
              <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
                <MapPin className="h-4 w-4" aria-hidden="true" />
                {member.city}, {member.country}
              </p>
            </div>
          </div>
        </div>
      </section>
      <section className="container grid gap-8 py-8 md:grid-cols-[minmax(0,1fr)_20rem] md:py-12">
        <div className="space-y-8">
          <section>
            <h2 className="text-xl font-semibold">회사 소개</h2>
            <p className="mt-3 whitespace-pre-wrap text-sm leading-7 text-muted-foreground">
              {description || '회사 소개가 등록되지 않았습니다.'}
            </p>
          </section>
          {member.representativeServices && (
            <section>
              <h2 className="text-xl font-semibold">대표 서비스</h2>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-7 text-muted-foreground">{member.representativeServices}</p>
            </section>
          )}
          {member.featuredProducts && (
            <section>
              <h2 className="text-xl font-semibold">대표 제품</h2>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-7 text-muted-foreground">{member.featuredProducts}</p>
            </section>
          )}
          {(member.companyBrochureUrl || member.productBrochureUrl) && (
            <section>
              <h2 className="text-xl font-semibold">소개 자료</h2>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {brochure('회사 소개서', member.companyBrochureUrl, member.companyBrochureName)}
                {brochure('제품 소개서', member.productBrochureUrl, member.productBrochureName)}
              </div>
            </section>
          )}
        </div>
        <aside className="h-fit rounded-xl border bg-card p-5">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">회원사 정보</p>
          <dl className="mt-4 space-y-4 text-sm">
            <div><dt className="text-muted-foreground">업종</dt><dd className="mt-1 font-medium">{member.industry}</dd></div>
            <div><dt className="text-muted-foreground">지역</dt><dd className="mt-1 font-medium">{member.city}, {member.country}</dd></div>
            <div><dt className="text-muted-foreground">회원 등급</dt><dd className="mt-1 font-medium">{t(`members.levels.${member.membershipLevel}` as any)}</dd></div>
            {member.website && (
              <div>
                <dt className="text-muted-foreground">웹사이트</dt>
                <dd className="mt-1"><a href={member.website} target="_blank" rel="noopener noreferrer" className="break-all font-medium text-primary hover:underline">{member.website}</a></dd>
              </div>
            )}
          </dl>
        </aside>
      </section>
    </div>
  );
}

function useDebounce<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export default function MembersPage() {
  const { hasPermission } = useAuth();
  const [, routeParams] = useRoute('/members/:id');
  const memberId = routeParams?.id;
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [country, setCountry] = useState('');
  const [industry, setIndustry] = useState('');
  const [membershipLevel, setMembershipLevel] = useState('');

  const debouncedSearch = useDebounce(search, 300);

  const detailQuery = useQuery({
    queryKey: ['/api/members', memberId],
    queryFn: ({ signal }) => fetchJson<PublicMemberDto>(`/api/members/${memberId}`, { signal }),
    enabled: Boolean(memberId),
  });

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: queryKeys.members.list({ page, search: debouncedSearch, country, industry, membershipLevel, limit: 12 }),
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        page: page.toString(),
        limit: '12',
        ...(debouncedSearch && { search: debouncedSearch }),
        ...(country && { country }),
        ...(industry && { industry }),
        ...(membershipLevel && { membershipLevel }),
      });
       return fetchJson<{ members: PublicMemberDto[]; totalPages: number }>(`/api/members?${params}`, { signal });
    },
    enabled: !memberId,
  });

  if (memberId) {
    if (detailQuery.isLoading) return <div className="container py-20 text-center text-muted-foreground">{t('common.loading')}</div>;
    if (detailQuery.isError || !detailQuery.data) {
      return (
        <div className="container py-20 text-center">
          <p className="text-muted-foreground">회원사 정보를 찾을 수 없습니다.</p>
          <Button asChild variant="outline" className="mt-4"><Link href="/members">목록으로</Link></Button>
        </div>
      );
    }
    return <MemberDetail member={detailQuery.data} />;
  }

  const members = data?.members || [];
  const totalPages = data?.totalPages || 1;

  const handleReset = () => {
    setSearch('');
    setCountry('');
    setIndustry('');
    setMembershipLevel('');
    setPage(1);
  };

  return (
    <div className="min-h-screen bg-background dark:bg-background">
      {/* Header */}
       <section className="page-banner bg-muted dark:bg-muted">
        <div className="container">
          <div className="text-center">
             <h1 className="mb-2 text-2xl font-bold text-foreground dark:text-foreground sm:mb-4 sm:text-4xl">{t('members.title')}</h1>
             <p className="text-sm text-muted-foreground dark:text-muted-foreground sm:text-lg">Member Directory / 会员名录</p>
          </div>
        </div>
      </section>

      {/* Search & Filter */}
       <section className="page-filter border-b border-border dark:border-border">
        <div className="container">
           <div className="mb-3 flex items-center justify-between gap-3 sm:mb-4">
             <h2 className="text-xl font-semibold text-foreground dark:text-foreground sm:text-2xl">회원 목록</h2>
            {hasPermission('member.manage') && (
               <Button className="h-9 px-3 text-sm" asChild data-testid="button-manage-members">
                <Link href="/admin?tab=members">
                  <Plus className="h-4 w-4 mr-2" />
                  회원 관리
                </Link>
              </Button>
            )}
          </div>
           <Card className="page-filter-card dark:border-border dark:bg-card">
             <div className="grid grid-cols-2 gap-2 sm:gap-4 md:grid-cols-4">
               <div className="col-span-2 min-w-0 md:col-span-2">
                 <label className="form-label page-filter-label text-foreground dark:text-foreground">{t('members.search.company')}</label>
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    placeholder="회사명 또는 키워드 입력..."
                    value={search}
                    onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                     className="page-filter-control pl-10"
                    data-testid="input-search-company"
                  />
                </div>
              </div>
              
               <div className="min-w-0">
                 <label className="form-label page-filter-label text-foreground dark:text-foreground">{t('members.search.country')}</label>
                <Select value={country || "all"} onValueChange={(value) => { setCountry(value === "all" ? "" : value); setPage(1); }}>
                   <SelectTrigger className="page-filter-control w-full px-2 text-xs sm:px-3 sm:text-sm" data-testid="select-country">
                    <SelectValue placeholder="국가 선택" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('common.all')}</SelectItem>
                    <SelectItem value="Korea">한국</SelectItem>
                    <SelectItem value="China">중국</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              
               <div className="min-w-0">
                 <label className="form-label page-filter-label text-foreground dark:text-foreground">{t('members.search.industry')}</label>
                <Select value={industry || "all"} onValueChange={(value) => { setIndustry(value === "all" ? "" : value); setPage(1); }}>
                   <SelectTrigger className="page-filter-control w-full px-2 text-xs sm:px-3 sm:text-sm" data-testid="select-industry">
                    <SelectValue placeholder="업종 선택" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('common.all')}</SelectItem>
                    <SelectItem value="제조업">제조업</SelectItem>
                    <SelectItem value="무역">무역</SelectItem>
                    <SelectItem value="IT/소프트웨어">IT/소프트웨어</SelectItem>
                    <SelectItem value="물류">물류</SelectItem>
                    <SelectItem value="금융">금융</SelectItem>
                    <SelectItem value="기타">기타</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            
             <div className="mt-2 grid grid-cols-2 gap-2 sm:mt-4 sm:gap-4 md:grid-cols-4">
               <div className="min-w-0">
                 <label className="form-label page-filter-label text-foreground dark:text-foreground">{t('members.search.level')}</label>
                <Select value={membershipLevel || "all"} onValueChange={(value) => { setMembershipLevel(value === "all" ? "" : value); setPage(1); }}>
                   <SelectTrigger className="page-filter-control w-full px-2 text-xs sm:px-3 sm:text-sm" data-testid="select-level">
                    <SelectValue placeholder="회원등급 선택" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('common.all')}</SelectItem>
                    <SelectItem value="regular">{t('members.levels.regular')}</SelectItem>
                    <SelectItem value="premium">{t('members.levels.premium')}</SelectItem>
                    <SelectItem value="sponsor">{t('members.levels.sponsor')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              
               <div className="flex items-end gap-2 md:col-span-3">
                 <Button className="page-filter-control w-full px-3" variant="outline" onClick={handleReset} data-testid="button-reset-filter">
                  <RefreshCw className="h-4 w-4" />
                  초기화
                </Button>
              </div>
            </div>
          </Card>
        </div>
      </section>

      {/* Members Grid */}
      <section className="py-16">
        <div className="container">
          <QueryState
            isLoading={isLoading}
            isError={isError}
            onRetry={() => refetch()}
            empty={members.length === 0}
            emptyMessage={t('common.empty')}
          >
            <>
              <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                {members.map((member: PublicMemberDto) => (
                  <MemberCard key={member.id} member={member} />
                ))}
              </div>
              
              {/* Pagination */}
              <PagePagination page={page} totalPages={totalPages} onPageChange={setPage} />
            </>
          </QueryState>
        </div>
      </section>
    </div>
  );
}
