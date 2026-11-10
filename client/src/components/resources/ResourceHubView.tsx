import { type ReactNode } from 'react';
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  BriefcaseBusiness,
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileText,
  Landmark,
  MapPinned,
  Newspaper,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Clock3,
} from 'lucide-react';

export type ResourceTopic = 'all' | 'regions' | 'industries' | 'trade' | 'support' | 'library';

export interface ResourcePost {
  id: string | number;
  slug: string;
  title: string;
  excerpt?: string | null;
  content?: string | null;
  contentType?: string | null;
  region?: string | null;
  industry?: string | null;
  tags?: string[] | null;
  publishedAt?: string | null;
  sourceName?: string | null;
  sourceUrl?: string | null;
  sourcePublishedAt?: string | null;
  dataAsOf?: string | null;
  lastVerifiedAt?: string | null;
  applicationStartAt?: string | null;
  applicationEndAt?: string | null;
  resourceStatus?: string | null;
  externalUrl?: string | null;
  fileUrl?: string | null;
  visibility?: string | null;
}

export interface ResourceHubViewProps {
  language: 'ko' | 'en' | 'zh';
  activeTopic: ResourceTopic;
  mode: 'home' | 'list' | 'detail';
  posts: ResourcePost[];
  total: number;
  page: number;
  totalPages: number;
  search: string;
  selectedRegion: string;
  selectedIndustry: string;
  selectedType: string;
  filterOptions: { regions: string[]; industries: string[]; types: string[] };
  loading: boolean;
  error: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  onTopicChange: (topic: ResourceTopic) => void;
  onSearchChange: (value: string) => void;
  onRegionChange: (value: string) => void;
  onIndustryChange: (value: string) => void;
  onTypeChange: (value: string) => void;
  onPageChange: (page: number) => void;
  onOpenPost: (post: ResourcePost) => void;
  onDownload: (post: ResourcePost) => void;
  onCreate: () => void;
  onRetry: () => void;
}

const copy = {
  ko: {
    eyebrow: 'KSCC · BUSINESS REFERENCE',
    title: '사천·충칭 비즈니스 인사이트',
    intro: '한국 기업의 중국 서부 진출에 필요한 지역 정보, 산업 동향과 실무 자료를 출처와 함께 확인하세요.',
    verified: '출처를 확인한 실무 정보',
    sourceNote: '공식 기관 및 원문 출처를 함께 제공합니다.',
    topics: '주제별로 살펴보기',
    latest: '최신 인사이트',
    allResources: '전체 자료',
    search: '자료, 키워드 검색',
    searchHint: '제목, 본문, 태그에서 검색',
    region: '지역',
    industry: '산업',
    type: '자료 유형',
    all: '전체',
    results: '검색 결과',
    resultSuffix: '건',
    emptyTitle: '조건에 맞는 자료가 없습니다',
    empty: '검색어나 필터를 조정해 다시 살펴보세요.',
    errorTitle: '자료를 불러오지 못했습니다',
    errorText: '잠시 후 다시 시도해 주세요.',
    retry: '다시 시도',
    loading: '자료를 불러오는 중',
    loadingText: '최신 자료를 정리하고 있습니다.',
    page: '페이지',
    of: '/',
    previous: '이전 페이지',
    next: '다음 페이지',
    read: '자료 보기',
    download: '자료 다운로드',
    create: '자료 등록',
    source: '출처',
    sourceDate: '원문 게시일',
    published: '게시일',
    dataAsOf: '기준일',
    checked: '최종 확인',
    application: '신청 기간',
    status: '상태',
    related: '지역·산업 정보',
    tags: '키워드',
    external: '원문 보기',
    back: '주제 목록',
    member: '회원 공개',
    public: '공개 자료',
    memberReady: '회원 열람 가능',
    noSource: '출처 정보가 제공되지 않았습니다.',
    choose: '관심 주제를 선택하세요',
    regionsTitle: '지역',
    regionsDesc: '사천성과 충칭의 투자 환경과 주요 도시',
    industriesTitle: '산업',
    industriesDesc: '현지 산업 구조와 협력 기회',
    tradeTitle: '무역·정책',
    tradeDesc: '통관, 규정과 시장 진입 참고 자료',
    supportTitle: '기업 지원',
    supportDesc: '지원 정책, 공고와 신청 안내',
    libraryTitle: '자료 라이브러리',
    libraryDesc: '보고서, 가이드와 실무 서식',
    publicTrust: '공식 출처 중심',
    actionable: '실무에 바로 쓰는 자료',
    trilingual: '한국어 · English · 中文',
    detail: '상세 정보',
    noExcerpt: '요약 정보가 없습니다.',
    dateUnknown: '날짜 미제공',
    legalDisclaimer: '법률·관세·인증 관련 안내는 일반 참고 정보이며, 개별 거래의 적법성 판단이나 전문 자문을 대체하지 않습니다. 적용 기관의 최신 원문을 확인하세요.',
  },
  en: {
    eyebrow: 'KSCC · BUSINESS REFERENCE',
    title: 'Sichuan & Chongqing business insights',
    intro: 'Explore regional intelligence, industry context and practical resources for Korean companies entering western China—with sources in view.',
    verified: 'Practical information, source-checked',
    sourceNote: 'Official institutions and original sources are clearly cited.',
    topics: 'Explore by topic',
    latest: 'Latest insights',
    allResources: 'All resources',
    search: 'Search resources and keywords',
    searchHint: 'Search titles, content and tags',
    region: 'Region',
    industry: 'Industry',
    type: 'Resource type',
    all: 'All',
    results: 'Results',
    resultSuffix: '',
    emptyTitle: 'No resources match these filters',
    empty: 'Try a different search or adjust your filters.',
    errorTitle: 'Resources could not be loaded',
    errorText: 'Please try again in a moment.',
    retry: 'Try again',
    loading: 'Loading resources',
    loadingText: 'Gathering the latest references.',
    page: 'Page',
    of: 'of',
    previous: 'Previous page',
    next: 'Next page',
    read: 'Read resource',
    download: 'Download resource',
    create: 'Add resource',
    source: 'Source',
    sourceDate: 'Source published',
    published: 'Published',
    dataAsOf: 'Data as of',
    checked: 'Last verified',
    application: 'Application period',
    status: 'Status',
    related: 'Region & industry',
    tags: 'Keywords',
    external: 'View original',
    back: 'Browse topics',
    member: 'Member access',
    public: 'Public resource',
    memberReady: 'Available to members',
    noSource: 'No source information was provided.',
    choose: 'Choose a topic to get started',
    regionsTitle: 'Regions',
    regionsDesc: 'Investment context and key cities across Sichuan and Chongqing',
    industriesTitle: 'Industries',
    industriesDesc: 'Local industry structure and partnership opportunities',
    tradeTitle: 'Trade & policy',
    tradeDesc: 'Customs, regulation and market-entry references',
    supportTitle: 'Business support',
    supportDesc: 'Support programs, notices and application guidance',
    libraryTitle: 'Resource library',
    libraryDesc: 'Reports, guides and practical templates',
    publicTrust: 'Official sources first',
    actionable: 'Built for practical use',
    trilingual: '한국어 · English · 中文',
    detail: 'Resource details',
    noExcerpt: 'No summary is available.',
    dateUnknown: 'Date not provided',
    legalDisclaimer: 'Legal, customs, and certification guidance is general information, not advice for a specific transaction. Confirm current requirements with the responsible authority.',
  },
  zh: {
    eyebrow: 'KSCC · 商务参考',
    title: '四川与重庆商业洞察',
    intro: '为开拓中国西部市场的韩国企业提供区域信息、产业动态与实务资料，并清晰标注信息来源。',
    verified: '来源可核查的实务信息',
    sourceNote: '注明官方机构及原始资料来源。',
    topics: '按主题浏览',
    latest: '最新洞察',
    allResources: '全部资料',
    search: '搜索资料与关键词',
    searchHint: '搜索标题、正文和标签',
    region: '地区',
    industry: '行业',
    type: '资料类型',
    all: '全部',
    results: '搜索结果',
    resultSuffix: ' 条',
    emptyTitle: '没有符合条件的资料',
    empty: '请尝试更换关键词或调整筛选条件。',
    errorTitle: '暂时无法加载资料',
    errorText: '请稍后重试。',
    retry: '重试',
    loading: '正在加载资料',
    loadingText: '正在整理最新参考信息。',
    page: '第',
    of: '页，共',
    previous: '上一页',
    next: '下一页',
    read: '查看资料',
    download: '下载资料',
    create: '添加资料',
    source: '来源',
    sourceDate: '原文发布日期',
    published: '发布日期',
    dataAsOf: '数据截至',
    checked: '最后核实',
    application: '申请期限',
    status: '状态',
    related: '地区与行业',
    tags: '关键词',
    external: '查看原文',
    back: '浏览主题',
    member: '会员可见',
    public: '公开资料',
    memberReady: '会员可访问',
    noSource: '未提供来源信息。',
    choose: '选择主题开始浏览',
    regionsTitle: '地区',
    regionsDesc: '四川与重庆的投资环境及重点城市',
    industriesTitle: '行业',
    industriesDesc: '当地产业结构与合作机会',
    tradeTitle: '贸易与政策',
    tradeDesc: '通关、法规与市场进入参考',
    supportTitle: '企业支持',
    supportDesc: '扶持政策、公告与申请指南',
    libraryTitle: '资料库',
    libraryDesc: '报告、指南与实用模板',
    publicTrust: '以官方来源为主',
    actionable: '面向实务应用',
    trilingual: '한국어 · English · 中文',
    detail: '资料详情',
    noExcerpt: '暂无摘要。',
    dateUnknown: '未提供日期',
    legalDisclaimer: '法律、海关及认证信息仅供一般参考，不构成具体交易的专业意见。请向主管机构核对最新原文。',
  },
} as const;
type ResourceCopy = { [Key in keyof typeof copy.en]: string };

function formatDate(value: string | null | undefined, language: 'ko' | 'en' | 'zh') {
  if (!value) return '';
  if (/^\d{4}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const locale = language === 'ko' ? 'ko-KR' : language === 'zh' ? 'zh-CN' : 'en-GB';
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
}

function topicName(topic: ResourceTopic, text: ResourceCopy) {
  const names: Record<ResourceTopic, string> = {
    all: text.allResources,
    regions: text.regionsTitle,
    industries: text.industriesTitle,
    trade: text.tradeTitle,
    support: text.supportTitle,
    library: text.libraryTitle,
  };
  return names[topic];
}

export default function ResourceHubView(props: ResourceHubViewProps) {
  const {
    language, activeTopic, mode, posts, total, page, totalPages, search,
    selectedRegion, selectedIndustry, selectedType, filterOptions, loading, error,
    isAuthenticated, isAdmin, onTopicChange, onSearchChange, onRegionChange,
    onIndustryChange, onTypeChange, onPageChange, onOpenPost, onDownload,
    onCreate, onRetry,
  } = props;
  const text: ResourceCopy = copy[language];
  const { regions, industries, types } = filterOptions;
  const topicCards = [
    { key: 'regions' as const, title: text.regionsTitle, description: text.regionsDesc, icon: MapPinned, tone: 'sage' },
    { key: 'industries' as const, title: text.industriesTitle, description: text.industriesDesc, icon: BriefcaseBusiness, tone: 'ochre' },
    { key: 'trade' as const, title: text.tradeTitle, description: text.tradeDesc, icon: Landmark, tone: 'coral' },
    { key: 'support' as const, title: text.supportTitle, description: text.supportDesc, icon: Building2, tone: 'blue' },
    { key: 'library' as const, title: text.libraryTitle, description: text.libraryDesc, icon: BookOpen, tone: 'plum' },
  ];
  const featured = posts.slice(0, mode === 'home' ? 3 : posts.length);
  const detailPost = mode === 'detail' ? posts[0] : undefined;
  const paginationLabel = language === 'zh'
    ? `${text.page} ${page} ${text.of} ${totalPages}`
    : `${text.page} ${page} ${text.of} ${totalPages}`;

  const open = (post: ResourcePost) => onOpenPost(post);
  const download = (post: ResourcePost) => onDownload(post);
  const renderMeta = (post: ResourcePost, compact = false) => (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 text-xs ${compact ? 'text-[#67736d]' : 'text-[#69766f]'}`}>
      {post.publishedAt && <span className="inline-flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5" />{formatDate(post.publishedAt, language)}</span>}
      {post.region && <span>{post.region}</span>}
      {post.industry && <span>{post.industry}</span>}
      {post.resourceStatus && <span className="inline-flex items-center gap-1 rounded-full bg-[#f3eee1] px-2 py-1 text-[#776444]"><CheckCircle2 className="h-3 w-3" />{post.resourceStatus}</span>}
      {post.visibility && post.visibility !== 'public' && <span className="inline-flex items-center gap-1 rounded-full bg-[#e9e9df] px-2 py-1 text-[#626e63]">{isAuthenticated ? text.memberReady : text.member}</span>}
    </div>
  );

  const renderPost = (post: ResourcePost, index: number) => (
    <article key={post.id} className="resource-card group">
      <button type="button" className="resource-card-main text-left" onClick={() => open(post)} aria-label={`${text.read}: ${post.title}`}>
        <div className="flex items-center justify-between gap-3">
          <span className="resource-type">{post.contentType || topicName(activeTopic, text)}</span>
          <ArrowUpRight className="h-4 w-4 shrink-0 text-[#819088] transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden="true" />
        </div>
        <h3 className="resource-card-title">{post.title}</h3>
        <p className="resource-card-excerpt">{post.excerpt || text.noExcerpt}</p>
        <div className="mt-5">{renderMeta(post, true)}</div>
        {post.sourceName && <p className="mt-4 flex items-center gap-2 border-t border-[#e9e5da] pt-3 text-xs text-[#647168]">
          <ShieldCheck className="h-3.5 w-3.5 text-[#557864]" />{post.sourceName}
        </p>}
      </button>
      {post.fileUrl && <button type="button" className="resource-download" onClick={() => download(post)} aria-label={`${text.download}: ${post.title}`}>
        <ArrowDownToLine className="h-4 w-4" /><span>{text.download}</span>
      </button>}
      <span className="sr-only">{index + 1}</span>
    </article>
  );

  return (
    <main className="resource-hub min-h-[70vh]">
      <style>{`
        .resource-hub {
          --ink: #193c36;
          --forest: #28594c;
          --moss: #e6eee7;
          --paper: #f7f6f0;
          --line: #e2e0d5;
          --muted: #68766e;
          background: var(--paper);
          color: var(--ink);
          font-family: "DM Sans", "Noto Sans KR", "Noto Sans SC", sans-serif;
        }
        .resource-hub *, .resource-hub *::before, .resource-hub *::after { box-sizing: border-box; }
        .resource-hub button, .resource-hub input, .resource-hub select { font: inherit; }
        .resource-wrap { width: min(1160px, calc(100% - 48px)); margin: 0 auto; }
        .resource-hero { position: relative; overflow: hidden; background: #e8eee7; border-bottom: 1px solid #dce4da; }
        .resource-hero::after { content:""; position:absolute; right:-5rem; top:-8rem; width:31rem; height:31rem; border:1px solid rgba(40,89,76,.12); border-radius:50%; box-shadow:0 0 0 3rem rgba(40,89,76,.035),0 0 0 6rem rgba(40,89,76,.025); pointer-events:none; }
        .resource-hero-inner { position:relative; z-index:1; display:grid; grid-template-columns:minmax(0,1fr) 290px; gap:3rem; align-items:end; padding:4.3rem 0 3.5rem; }
        .resource-eyebrow { display:inline-flex; align-items:center; gap:.55rem; color:#557765; font-size:.7rem; font-weight:700; letter-spacing:.14em; text-transform:uppercase; }
        .resource-hero h1 { max-width:760px; margin:1rem 0 .85rem; color:#193c36; font-family:"Newsreader", "Noto Serif KR", serif; font-size:clamp(2.35rem,5vw,4.25rem); font-weight:500; letter-spacing:-.045em; line-height:1.03; }
        .resource-hero p { max-width:690px; margin:0; color:#56675f; font-size:clamp(.98rem,1.5vw,1.1rem); line-height:1.75; }
        .resource-trust { padding:1.25rem 1.35rem; border:1px solid rgba(40,89,76,.16); border-radius:5px; background:rgba(250,250,245,.64); }
        .resource-trust-mark { display:flex; align-items:center; gap:.7rem; color:#28594c; font-size:.9rem; font-weight:700; }
        .resource-trust p { margin:.65rem 0 0 2rem; font-size:.78rem; line-height:1.6; }
        .resource-proof { display:flex; align-items:center; gap:1.1rem; padding:1rem 0; border-bottom:1px solid var(--line); color:#627168; font-size:.72rem; }
        .resource-proof span { display:inline-flex; align-items:center; gap:.45rem; }
        .resource-proof span + span { padding-left:1.1rem; border-left:1px solid #d9d9ce; }
        .resource-content { padding:2.2rem 0 5rem; }
        .resource-topic-heading { display:flex; align-items:end; justify-content:space-between; margin-bottom:1rem; }
        .resource-kicker { color:#74847a; font-size:.68rem; font-weight:700; letter-spacing:.12em; text-transform:uppercase; }
        .resource-topic-heading h2, .resource-section-heading h2 { margin:.3rem 0 0; color:#203f38; font-family:"Newsreader","Noto Serif KR",serif; font-size:1.75rem; font-weight:500; letter-spacing:-.025em; }
        .resource-topic-grid { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:.75rem; }
        .resource-topic { display:flex; min-height:150px; flex-direction:column; align-items:flex-start; padding:1.1rem; border:1px solid var(--line); border-radius:5px; background:#fbfaf6; text-align:left; transition:transform .2s ease, border-color .2s ease, background .2s ease; }
        .resource-topic:hover, .resource-topic[aria-pressed="true"] { transform:translateY(-2px); border-color:#9caf9f; background:#f2f5ef; }
        .resource-topic-icon { display:grid; width:34px; height:34px; place-items:center; border-radius:4px; }
        .resource-topic-title { margin-top:1.05rem; color:#29483e; font-size:.94rem; font-weight:700; }
        .resource-topic-desc { margin-top:.35rem; color:#728078; font-size:.72rem; line-height:1.5; }
        .tone-sage .resource-topic-icon { background:#e2eee6; color:#4e765f; }
        .tone-ochre .resource-topic-icon { background:#f2ead9; color:#997a42; }
        .tone-coral .resource-topic-icon { background:#f3e5dd; color:#a8674d; }
        .tone-blue .resource-topic-icon { background:#e3ebec; color:#547b7e; }
        .tone-plum .resource-topic-icon { background:#ebe7ef; color:#766980; }
        .resource-listing { margin-top:3.1rem; }
        .resource-section-heading { display:flex; align-items:end; justify-content:space-between; gap:1rem; margin-bottom:1.15rem; }
        .resource-count { color:#6a7971; font-size:.8rem; }
        .resource-toolbar { display:grid; grid-template-columns:minmax(230px,1.5fr) repeat(3,minmax(130px,.75fr)); gap:.65rem; margin-bottom:1.15rem; padding:.7rem; border:1px solid var(--line); border-radius:5px; background:#eeeee7; }
        .resource-search { position:relative; }
        .resource-search svg { position:absolute; left:.8rem; top:50%; transform:translateY(-50%); color:#718078; }
        .resource-input, .resource-select { width:100%; min-height:42px; padding:.65rem .75rem; border:1px solid #d8dbd1; border-radius:3px; outline:none; background:#fbfaf6; color:#24443c; font-size:.82rem; }
        .resource-input { padding-left:2.35rem; }
        .resource-input:focus, .resource-select:focus { border-color:#557d68; box-shadow:0 0 0 3px rgba(85,125,104,.13); }
        .resource-card-grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:.85rem; }
        .resource-card { display:flex; min-width:0; flex-direction:column; border:1px solid var(--line); border-radius:5px; background:#fbfaf6; transition:transform .2s ease, border-color .2s ease, box-shadow .2s ease; }
        .resource-card:hover { transform:translateY(-2px); border-color:#c4cec2; box-shadow:0 8px 20px rgba(29,60,49,.055); }
        .resource-card-main { flex:1; padding:1.2rem; border:0; background:transparent; color:inherit; cursor:pointer; }
        .resource-type { color:#658070; font-size:.66rem; font-weight:700; letter-spacing:.1em; text-transform:uppercase; }
        .resource-card-title { margin:1rem 0 .5rem; color:#203f38; font-family:"Newsreader","Noto Serif KR",serif; font-size:1.23rem; font-weight:500; line-height:1.35; letter-spacing:-.015em; }
        .resource-card-excerpt { display:-webkit-box; overflow:hidden; min-height:3.1rem; margin:0; color:#69766f; font-size:.82rem; line-height:1.6; -webkit-box-orient:vertical; -webkit-line-clamp:2; }
        .resource-download { display:flex; align-items:center; justify-content:center; gap:.45rem; min-height:42px; margin:0 1.2rem 1rem; border:1px solid #dbe0d8; border-radius:3px; background:transparent; color:#365b4b; font-size:.77rem; font-weight:600; cursor:pointer; transition:background .18s ease; }
        .resource-download:hover { background:#edf2ec; }
        .resource-pagination { display:flex; align-items:center; justify-content:center; gap:1rem; margin-top:1.65rem; }
        .resource-page-button, .resource-action { display:inline-flex; align-items:center; justify-content:center; gap:.5rem; min-height:40px; padding:.55rem .85rem; border:1px solid #d7ddd4; border-radius:3px; background:#fbfaf6; color:#315849; font-size:.79rem; font-weight:600; cursor:pointer; transition:background .18s ease, border-color .18s ease; }
        .resource-page-button:hover:not(:disabled), .resource-action:hover { border-color:#9cad9c; background:#edf2ec; }
        .resource-page-button:disabled { opacity:.43; cursor:not-allowed; }
        .resource-admin { display:inline-flex; min-height:40px; align-items:center; gap:.45rem; padding:.55rem .85rem; border:0; border-radius:3px; background:#28594c; color:#fff; font-size:.8rem; font-weight:600; cursor:pointer; }
        .resource-admin:hover { background:#1f493d; }
        .resource-empty, .resource-error { display:flex; min-height:210px; flex-direction:column; align-items:center; justify-content:center; padding:2rem; border:1px dashed #cbd3c9; border-radius:5px; text-align:center; }
        .resource-empty-icon { display:grid; width:42px; height:42px; place-items:center; border-radius:50%; background:#e8eee7; color:#527461; }
        .resource-empty h3, .resource-error h3 { margin:.9rem 0 .35rem; color:#29483e; font-family:"Newsreader","Noto Serif KR",serif; font-size:1.3rem; font-weight:500; }
        .resource-empty p, .resource-error p { max-width:360px; margin:0; color:#718078; font-size:.82rem; line-height:1.6; }
        .resource-error { border-color:#dfc9bd; background:#faf3ef; }
        .resource-error .resource-empty-icon { background:#f3e5dd; color:#9b624c; }
        .resource-skeleton { height:232px; border:1px solid var(--line); border-radius:5px; background:linear-gradient(90deg,#efeee7 25%,#f7f6f0 40%,#efeee7 60%); background-size:200% 100%; animation:resource-shimmer 1.4s ease-in-out infinite; }
        @keyframes resource-shimmer { to { background-position-x:-200%; } }
        .resource-detail { display:grid; grid-template-columns:minmax(0,1fr) 280px; gap:2.2rem; align-items:start; }
        .resource-detail-main { min-width:0; }
        .resource-back { display:inline-flex; align-items:center; gap:.45rem; margin:0 0 1.5rem; border:0; background:none; color:#527461; font-size:.8rem; font-weight:600; cursor:pointer; }
        .resource-detail h2 { margin:.7rem 0 1rem; color:#193c36; font-family:"Newsreader","Noto Serif KR",serif; font-size:clamp(2rem,4vw,3.1rem); font-weight:500; letter-spacing:-.04em; line-height:1.15; }
        .resource-detail-excerpt { margin:1rem 0 1.6rem; color:#52665c; font-size:1.05rem; line-height:1.7; }
        .resource-body { color:#394f45; font-size:.96rem; line-height:1.9; white-space:pre-wrap; overflow-wrap:anywhere; }
        .resource-body:empty { display:none; }
        .resource-detail-aside { position:sticky; top:1rem; padding:1.25rem; border:1px solid var(--line); border-radius:5px; background:#fbfaf6; }
        .resource-detail-aside h3 { margin:0 0 1rem; color:#28493e; font-family:"Newsreader","Noto Serif KR",serif; font-size:1.2rem; font-weight:500; }
        .resource-data-row { padding:.7rem 0; border-top:1px solid #e9e5da; }
        .resource-data-label { display:block; margin-bottom:.25rem; color:#879189; font-size:.65rem; font-weight:700; letter-spacing:.08em; text-transform:uppercase; }
        .resource-data-value { color:#3e594c; font-size:.8rem; line-height:1.5; overflow-wrap:anywhere; }
        .resource-source-link { color:#315e4c; text-decoration:underline; text-decoration-color:#aec0af; text-underline-offset:3px; }
        .resource-detail-actions { display:grid; gap:.55rem; margin-top:1rem; }
        .resource-detail-actions .resource-action { width:100%; }
        .resource-source-note { margin-top:1.5rem; padding:1rem; border-left:3px solid #819b83; background:#edf1e9; color:#56695e; font-size:.78rem; line-height:1.6; }
        .resource-focus { display:flex; align-items:center; gap:.65rem; margin-top:2rem; color:#63756a; font-size:.76rem; }
        .resource-focus svg { color:#658070; }
        .resource-hub button:focus-visible, .resource-hub a:focus-visible { outline:3px solid rgba(53,104,79,.38); outline-offset:3px; }
        @media (max-width: 900px) {
          .resource-topic-grid { grid-template-columns:repeat(3,minmax(0,1fr)); }
          .resource-card-grid { grid-template-columns:repeat(2,minmax(0,1fr)); }
          .resource-toolbar { grid-template-columns:repeat(3,minmax(0,1fr)); }
          .resource-search { grid-column:1/-1; }
          .resource-detail { grid-template-columns:minmax(0,1fr) 240px; gap:1.3rem; }
        }
        @media (max-width: 640px) {
          .resource-wrap { width:min(100% - 32px, 520px); }
          .resource-hero::after { right:-14rem; top:-6rem; }
          .resource-hero-inner { grid-template-columns:1fr; gap:1.4rem; padding:2.6rem 0 1.8rem; }
          .resource-hero h1 { max-width:510px; margin-top:.8rem; font-size:2.55rem; }
          .resource-hero p { font-size:.92rem; }
          .resource-trust { max-width:390px; padding:1rem; }
          .resource-proof { flex-wrap:wrap; gap:.7rem; padding:.8rem 0; }
          .resource-proof span + span { padding-left:0; border:0; }
          .resource-content { padding:1.55rem 0 3.5rem; }
          .resource-topic-grid { grid-template-columns:repeat(2,minmax(0,1fr)); gap:.55rem; }
          .resource-topic { min-height:135px; padding:.85rem; }
          .resource-topic:last-child { grid-column:1/-1; min-height:105px; }
          .resource-topic-title { margin-top:.75rem; font-size:.86rem; }
          .resource-topic-desc { font-size:.68rem; }
          .resource-listing { margin-top:2.3rem; }
          .resource-section-heading { align-items:flex-start; }
          .resource-section-heading h2, .resource-topic-heading h2 { font-size:1.5rem; }
          .resource-admin { min-height:36px; padding:.45rem .6rem; font-size:.73rem; }
          .resource-toolbar { grid-template-columns:1fr 1fr; padding:.55rem; }
          .resource-search { grid-column:1/-1; }
          .resource-select { min-height:40px; font-size:.76rem; }
          .resource-card-grid { grid-template-columns:1fr; gap:.65rem; }
          .resource-card-main { padding:1rem; }
          .resource-card-title { margin-top:.75rem; font-size:1.15rem; }
          .resource-card-excerpt { min-height:0; }
          .resource-download { margin:0 .9rem .8rem; }
          .resource-detail { grid-template-columns:1fr; gap:1.5rem; }
          .resource-detail-aside { position:static; }
          .resource-detail h2 { font-size:2.2rem; }
          .resource-pagination { gap:.5rem; }
          .resource-page-button { min-height:38px; padding:.45rem .6rem; font-size:.72rem; }
        }
        @media (prefers-reduced-motion: reduce) {
          .resource-hub *, .resource-hub *::before, .resource-hub *::after { scroll-behavior:auto !important; animation-duration:.01ms !important; transition-duration:.01ms !important; }
        }
      `}</style>

      <section className="resource-hero" aria-labelledby="resource-page-title">
        <div className="resource-wrap resource-hero-inner">
          <div>
            <div className="resource-eyebrow"><span className="inline-block h-1.5 w-1.5 rounded-full bg-[#668671]" />{text.eyebrow}</div>
            <h1 id="resource-page-title">{mode === 'detail' && detailPost ? detailPost.title : text.title}</h1>
            {mode !== 'detail' && <p>{text.intro}</p>}
            {mode === 'detail' && detailPost && <p>{detailPost.excerpt || text.noExcerpt}</p>}
          </div>
          <div className="resource-trust">
            <div className="resource-trust-mark"><ShieldCheck className="h-5 w-5" />{text.verified}</div>
            <p>{text.sourceNote}</p>
          </div>
        </div>
      </section>

      <div className="resource-wrap">
        <div className="resource-proof" aria-label={text.verified}>
          <span><ShieldCheck className="h-4 w-4" />{text.publicTrust}</span>
          <span><Sparkles className="h-4 w-4" />{text.actionable}</span>
          <span><BookOpen className="h-4 w-4" />{text.trilingual}</span>
        </div>
      </div>

      <div className="resource-wrap resource-content">
        {mode === 'detail' ? (
          loading ? (
            <div className="resource-detail" aria-label={text.loading}><div className="resource-skeleton" /><div className="resource-skeleton" /></div>
          ) : error ? (
            <div className="resource-error" role="alert">
              <div className="resource-empty-icon"><Newspaper className="h-5 w-5" /></div>
              <h3>{text.errorTitle}</h3><p>{text.errorText}</p>
              <button type="button" className="resource-action mt-4" onClick={onRetry}>{text.retry}</button>
            </div>
          ) : detailPost ? (
            <article className="resource-detail">
              <div className="resource-detail-main">
                <button type="button" className="resource-back" onClick={() => onTopicChange(activeTopic)}>
                  <ArrowLeft className="h-4 w-4" />{text.back}
                </button>
                <div className="resource-eyebrow"><FileText className="h-3.5 w-3.5" />{detailPost.contentType || topicName(activeTopic, text)}</div>
                <h2>{detailPost.title}</h2>
                {renderMeta(detailPost)}
                {detailPost.excerpt && <p className="resource-detail-excerpt">{detailPost.excerpt}</p>}
                <div className="my-6 h-px bg-[#e2e0d5]" />
                <div className="resource-body">{detailPost.content || ''}</div>
                {detailPost.tags && detailPost.tags.length > 0 && (
                  <div className="mt-7 border-t border-[#e2e0d5] pt-5">
                    <div className="resource-data-label mb-2">{text.tags}</div>
                    <div className="flex flex-wrap gap-2">{detailPost.tags.map((tag) => <span key={tag} className="rounded-full bg-[#e8eee7] px-3 py-1.5 text-xs text-[#547060]">{tag}</span>)}</div>
                  </div>
                )}
              </div>
              <aside className="resource-detail-aside" aria-label={text.detail}>
                <h3>{text.detail}</h3>
                <div className="resource-data-row">
                  <span className="resource-data-label">{text.source}</span>
                  {detailPost.sourceName ? (
                    detailPost.sourceUrl
                      ? <a className="resource-data-value resource-source-link" href={detailPost.sourceUrl} target="_blank" rel="noreferrer">{detailPost.sourceName}<ArrowUpRight className="ml-1 inline h-3 w-3" /></a>
                      : <span className="resource-data-value">{detailPost.sourceName}</span>
                  ) : <span className="resource-data-value">{text.noSource}</span>}
                </div>
                {detailPost.sourcePublishedAt && <div className="resource-data-row"><span className="resource-data-label">{text.sourceDate}</span><span className="resource-data-value">{formatDate(detailPost.sourcePublishedAt, language)}</span></div>}
                {detailPost.publishedAt && <div className="resource-data-row"><span className="resource-data-label">{text.published}</span><span className="resource-data-value">{formatDate(detailPost.publishedAt, language)}</span></div>}
                {detailPost.dataAsOf && <div className="resource-data-row"><span className="resource-data-label">{text.dataAsOf}</span><span className="resource-data-value">{formatDate(detailPost.dataAsOf, language)}</span></div>}
                {detailPost.lastVerifiedAt && <div className="resource-data-row"><span className="resource-data-label">{text.checked}</span><span className="resource-data-value">{formatDate(detailPost.lastVerifiedAt, language)}</span></div>}
                {(detailPost.applicationStartAt || detailPost.applicationEndAt) && <div className="resource-data-row">
                  <span className="resource-data-label">{text.application}</span>
                  <span className="resource-data-value">{formatDate(detailPost.applicationStartAt, language) || '—'} – {formatDate(detailPost.applicationEndAt, language) || '—'}</span>
                </div>}
                {detailPost.resourceStatus && <div className="resource-data-row"><span className="resource-data-label">{text.status}</span><span className="resource-data-value">{detailPost.resourceStatus}</span></div>}
                {(detailPost.region || detailPost.industry) && <div className="resource-data-row"><span className="resource-data-label">{text.related}</span><span className="resource-data-value">{[detailPost.region, detailPost.industry].filter(Boolean).join(' · ')}</span></div>}
                <div className="resource-detail-actions">
                  {detailPost.fileUrl && <button type="button" className="resource-admin justify-center" onClick={() => download(detailPost)}><ArrowDownToLine className="h-4 w-4" />{text.download}</button>}
                  {detailPost.externalUrl && <a className="resource-action" href={detailPost.externalUrl} target="_blank" rel="noreferrer"><ArrowUpRight className="h-4 w-4" />{text.external}</a>}
                </div>
                <div className="resource-source-note"><ShieldCheck className="mr-1 inline h-4 w-4" />{text.sourceNote}</div>
                {detailPost.contentType === 'guide' && <p className="resource-source-note">{text.legalDisclaimer}</p>}
              </aside>
            </article>
          ) : (
            <EmptyState title={text.emptyTitle} message={text.empty} icon={<Newspaper className="h-5 w-5" />} />
          )
        ) : (
          <>
            {mode === 'home' && (
              <section aria-labelledby="topic-heading">
                <div className="resource-topic-heading">
                  <div><div className="resource-kicker">{text.choose}</div><h2 id="topic-heading">{text.topics}</h2></div>
                </div>
                <div className="resource-topic-grid">
                  {topicCards.map(({ key, title, description, icon: Icon, tone }) => (
                    <button key={key} type="button" className={`resource-topic tone-${tone}`} onClick={() => onTopicChange(key)} aria-pressed={activeTopic === key}>
                      <span className="resource-topic-icon"><Icon className="h-[17px] w-[17px]" /></span>
                      <span className="resource-topic-title">{title}</span>
                      <span className="resource-topic-desc">{description}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <section className="resource-listing" aria-labelledby="listing-heading">
              <div className="resource-section-heading">
                <div>
                  <div className="resource-kicker">{mode === 'home' ? text.latest : topicName(activeTopic, text)}</div>
                  <h2 id="listing-heading">{mode === 'home' ? text.latest : text.allResources}</h2>
                </div>
                <div className="flex items-center gap-2">
                  <span className="resource-count">{text.results}: {total}{text.resultSuffix}</span>
                  {isAdmin && <button type="button" className="resource-admin" onClick={onCreate}><FileText className="h-4 w-4" />{text.create}</button>}
                </div>
              </div>

              <div className="resource-toolbar" role="search" aria-label={text.searchHint}>
                <label className="resource-search">
                  <span className="sr-only">{text.search}</span><Search className="h-4 w-4" />
                  <input className="resource-input" type="search" value={search} placeholder={text.search} onChange={(event) => onSearchChange(event.target.value)} />
                </label>
                <label>
                  <span className="sr-only">{text.region}</span>
                  <select className="resource-select" value={selectedRegion} onChange={(event) => onRegionChange(event.target.value)} aria-label={text.region}>
                    <option value="">{text.region}: {text.all}</option>{regions.map((region) => <option key={region} value={region}>{region}</option>)}
                  </select>
                </label>
                <label>
                  <span className="sr-only">{text.industry}</span>
                  <select className="resource-select" value={selectedIndustry} onChange={(event) => onIndustryChange(event.target.value)} aria-label={text.industry}>
                    <option value="">{text.industry}: {text.all}</option>{industries.map((industry) => <option key={industry} value={industry}>{industry}</option>)}
                  </select>
                </label>
                <label>
                  <span className="sr-only">{text.type}</span>
                  <select className="resource-select" value={selectedType} onChange={(event) => onTypeChange(event.target.value)} aria-label={text.type}>
                    <option value="">{text.type}: {text.all}</option>{types.map((type) => <option key={type} value={type}>{type}</option>)}
                  </select>
                </label>
              </div>

              {loading ? (
                <div className="resource-card-grid" aria-label={text.loading} aria-busy="true">
                  <div className="resource-skeleton" /><div className="resource-skeleton" /><div className="resource-skeleton" />
                </div>
              ) : error ? (
                <div className="resource-error" role="alert">
                  <div className="resource-empty-icon"><Newspaper className="h-5 w-5" /></div><h3>{text.errorTitle}</h3><p>{text.errorText}</p>
                  <button type="button" className="resource-action mt-4" onClick={onRetry}>{text.retry}</button>
                </div>
              ) : featured.length > 0 ? (
                <div className="resource-card-grid">{featured.map(renderPost)}</div>
              ) : (
                <EmptyState title={text.emptyTitle} message={text.empty} icon={<SlidersHorizontal className="h-5 w-5" />} />
              )}

              {!loading && !error && totalPages > 1 && (
                <nav className="resource-pagination" aria-label="Pagination">
                  <button className="resource-page-button" type="button" onClick={() => onPageChange(page - 1)} disabled={page <= 1} aria-label={text.previous}>
                    <ChevronLeft className="h-4 w-4" /><span className="hidden sm:inline">{text.previous}</span>
                  </button>
                  <span className="resource-count" aria-live="polite">{paginationLabel}</span>
                  <button className="resource-page-button" type="button" onClick={() => onPageChange(page + 1)} disabled={page >= totalPages} aria-label={text.next}>
                    <span className="hidden sm:inline">{text.next}</span><ChevronRight className="h-4 w-4" />
                  </button>
                </nav>
              )}
            </section>
            {!isAuthenticated && mode === 'home' && <div className="resource-focus"><Clock3 className="h-4 w-4" />{text.sourceNote}</div>}
          </>
        )}
      </div>
    </main>
  );
}

function EmptyState({ title, message, icon }: { title: string; message: string; icon: ReactNode }) {
  return <div className="resource-empty" role="status"><div className="resource-empty-icon">{icon}</div><h3>{title}</h3><p>{message}</p></div>;
}
