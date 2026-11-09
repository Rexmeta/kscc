import { RESOURCE_META_KEYS } from "@shared/postMetaKeys";
import { storage } from "./storage";

type DraftSeed = {
  slug: string;
  title: string;
  contentType: "region" | "industry" | "guide" | "policy" | "document" | "article";
  category: string;
  region?: string;
  industry?: string;
  sourceName?: string;
  sourceUrl?: string;
  documentKind?: string;
  documentLanguage?: string;
};

const officialSources = {
  sichuan: { name: "쓰촨성 정부", url: "https://www.sc.gov.cn/" },
  chongqing: { name: "충칭시 정부", url: "https://www.cq.gov.cn/" },
  commerce: { name: "충칭시 상무위원회", url: "https://sww.cq.gov.cn/" },
  kotra: { name: "KOTRA 해외경제정보드림", url: "https://dream.kotra.or.kr/" },
  customs: { name: "대한민국 관세청", url: "https://www.customs.go.kr/" },
  bizinfo: { name: "기업마당", url: "https://www.bizinfo.go.kr/" },
  exportVoucher: { name: "수출바우처", url: "https://www.exportvoucher.com/" },
};

const draftSeeds: DraftSeed[] = [
  { slug: "kscc-region-sichuan-overview", title: "쓰촨성 한눈에 보기", contentType: "region", category: "reports", region: "쓰촨성", sourceName: officialSources.sichuan.name, sourceUrl: officialSources.sichuan.url },
  { slug: "kscc-region-chongqing-overview", title: "충칭시 한눈에 보기", contentType: "region", category: "reports", region: "충칭시", sourceName: officialSources.chongqing.name, sourceUrl: officialSources.chongqing.url },
  { slug: "kscc-region-sichuan-city-industry-map", title: "쓰촨성 주요 도시별 산업지도", contentType: "region", category: "reports", region: "쓰촨성", sourceName: officialSources.sichuan.name, sourceUrl: officialSources.sichuan.url },
  { slug: "kscc-region-chongqing-industrial-zones", title: "충칭 주요 산업구역 안내", contentType: "region", category: "reports", region: "충칭시", sourceName: officialSources.chongqing.name, sourceUrl: officialSources.chongqing.url },
  { slug: "kscc-region-chengdu-chongqing-economic-circle", title: "청두·충칭 경제권 소개", contentType: "region", category: "reports", region: "쓰촨성·충칭시", sourceName: officialSources.sichuan.name, sourceUrl: officialSources.sichuan.url },
  { slug: "kscc-region-industry-ecosystem", title: "주요 산업 및 기업 생태계", contentType: "region", category: "reports", region: "쓰촨성·충칭시", sourceName: officialSources.chongqing.name, sourceUrl: officialSources.chongqing.url },
  { slug: "kscc-region-logistics-infrastructure", title: "물류·교통·수출입 인프라", contentType: "region", category: "reports", region: "쓰촨성·충칭시", sourceName: officialSources.chongqing.name, sourceUrl: officialSources.chongqing.url },
  { slug: "kscc-region-korea-business-opportunities", title: "한국 기업 진출 기회", contentType: "region", category: "reports", region: "쓰촨성·충칭시", sourceName: officialSources.kotra.name, sourceUrl: officialSources.kotra.url },

  { slug: "kscc-industry-sichuan-six-industries", title: "쓰촨성 6대 주요 산업 분석", contentType: "industry", category: "reports", region: "쓰촨성", sourceName: officialSources.sichuan.name, sourceUrl: officialSources.sichuan.url },
  { slug: "kscc-industry-chongqing-automotive", title: "충칭 자동차 산업과 한국 부품기업의 기회", contentType: "industry", category: "reports", region: "충칭시", industry: "자동차·모빌리티", sourceName: officialSources.kotra.name, sourceUrl: officialSources.kotra.url },
  { slug: "kscc-industry-chengdu-electronics", title: "청두 전자정보 산업 생태계", contentType: "industry", category: "reports", region: "쓰촨성", industry: "전자정보", sourceName: officialSources.sichuan.name, sourceUrl: officialSources.sichuan.url },
  { slug: "kscc-industry-sichuan-battery-energy", title: "쓰촨성 배터리·에너지 소재 산업", contentType: "industry", category: "reports", region: "쓰촨성", industry: "배터리·에너지", sourceName: officialSources.sichuan.name, sourceUrl: officialSources.sichuan.url },
  { slug: "kscc-industry-deyang-equipment", title: "더양 장비제조·중공업 클러스터", contentType: "industry", category: "reports", region: "쓰촨성", industry: "기계·첨단제조", sourceName: officialSources.sichuan.name, sourceUrl: officialSources.sichuan.url },
  { slug: "kscc-industry-mianyang-high-tech", title: "몐양 전자·첨단기술 산업", contentType: "industry", category: "reports", region: "쓰촨성", industry: "전자정보·첨단기술", sourceName: officialSources.sichuan.name, sourceUrl: officialSources.sichuan.url },
  { slug: "kscc-industry-yibin-battery", title: "이빈 배터리·신에너지 산업", contentType: "industry", category: "reports", region: "쓰촨성", industry: "배터리·신에너지", sourceName: officialSources.sichuan.name, sourceUrl: officialSources.sichuan.url },
  { slug: "kscc-industry-chongqing-electronics-supply-chain", title: "충칭 전자·노트북 공급망", contentType: "industry", category: "reports", region: "충칭시", industry: "전자정보", sourceName: officialSources.chongqing.name, sourceUrl: officialSources.chongqing.url },
  { slug: "kscc-industry-sichuan-food-tea", title: "쓰촨 식품·차 산업의 한국 시장성", contentType: "industry", category: "reports", region: "쓰촨성", industry: "식품·차", sourceName: officialSources.kotra.name, sourceUrl: officialSources.kotra.url },
  { slug: "kscc-industry-chengdu-korean-consumer-goods", title: "한국 화장품·소비재의 청두 시장 진출", contentType: "industry", category: "reports", region: "쓰촨성", industry: "화장품·소비재", sourceName: officialSources.kotra.name, sourceUrl: officialSources.kotra.url },
  { slug: "kscc-industry-korea-china-cooperation", title: "한중 산업별 협력 유망 분야", contentType: "industry", category: "reports", region: "쓰촨성·충칭시", sourceName: officialSources.kotra.name, sourceUrl: officialSources.kotra.url },
  { slug: "kscc-industry-monthly-market-briefing", title: "쓰촨·충칭 월간 시장 브리핑", contentType: "article", category: "reports", region: "쓰촨성·충칭시", sourceName: officialSources.kotra.name, sourceUrl: officialSources.kotra.url },

  { slug: "kscc-trade-import-to-korea", title: "중국에서 한국으로 수입하는 절차", contentType: "guide", category: "guides", region: "한국·중국", sourceName: officialSources.customs.name, sourceUrl: officialSources.customs.url },
  { slug: "kscc-trade-export-to-china", title: "한국에서 중국으로 수출하는 절차", contentType: "guide", category: "guides", region: "한국·중국", sourceName: officialSources.customs.name, sourceUrl: officialSources.customs.url },
  { slug: "kscc-trade-hs-code-classification", title: "HS Code 확인과 품목분류", contentType: "guide", category: "guides", region: "한국·중국", sourceName: officialSources.customs.name, sourceUrl: officialSources.customs.url },
  { slug: "kscc-trade-fta-rcep", title: "한중 FTA·RCEP 활용", contentType: "guide", category: "guides", region: "한국·중국", sourceName: officialSources.customs.name, sourceUrl: officialSources.customs.url },
  { slug: "kscc-trade-origin-certificate", title: "원산지증명서 발급 안내", contentType: "guide", category: "guides", region: "한국·중국", sourceName: officialSources.customs.name, sourceUrl: officialSources.customs.url },
  { slug: "kscc-trade-required-documents", title: "수출입 필수 서류", contentType: "guide", category: "guides", region: "한국·중국", sourceName: officialSources.customs.name, sourceUrl: officialSources.customs.url },
  { slug: "kscc-trade-incoterms-2020", title: "인코텀즈 2020", contentType: "guide", category: "guides", region: "국제 거래", sourceName: officialSources.kotra.name, sourceUrl: officialSources.kotra.url },
  { slug: "kscc-trade-korea-product-certification", title: "중국 제품 수입 시 한국 인증", contentType: "guide", category: "guides", region: "한국", sourceName: officialSources.customs.name, sourceUrl: officialSources.customs.url },
  { slug: "kscc-trade-china-market-certification", title: "중국 시장 진출 시 인증·등록", contentType: "guide", category: "guides", region: "중국", sourceName: officialSources.kotra.name, sourceUrl: officialSources.kotra.url },
  { slug: "kscc-trade-payment-risk", title: "무역대금 결제와 리스크", contentType: "guide", category: "guides", region: "한국·중국", sourceName: officialSources.kotra.name, sourceUrl: officialSources.kotra.url },
  { slug: "kscc-trade-international-logistics", title: "국제물류 및 운송 실무", contentType: "guide", category: "guides", region: "한국·중국", sourceName: officialSources.customs.name, sourceUrl: officialSources.customs.url },
  { slug: "kscc-trade-disputes-supplier-check", title: "무역 분쟁과 공급업체 검증", contentType: "guide", category: "guides", region: "한국·중국", sourceName: officialSources.kotra.name, sourceUrl: officialSources.kotra.url },

  { slug: "kscc-policy-export-support-korea", title: "한국 기업 대상 수출지원사업", contentType: "policy", category: "reports", region: "한국", sourceName: officialSources.exportVoucher.name, sourceUrl: officialSources.exportVoucher.url },
  { slug: "kscc-policy-kotra-overseas-market", title: "KOTRA 해외시장 진출 지원", contentType: "policy", category: "reports", region: "한국·중국", sourceName: officialSources.kotra.name, sourceUrl: officialSources.kotra.url },
  { slug: "kscc-policy-sme-overseas-expansion", title: "중소기업 해외진출 지원", contentType: "policy", category: "reports", region: "한국", sourceName: officialSources.bizinfo.name, sourceUrl: officialSources.bizinfo.url },
  { slug: "kscc-policy-trade-insurance-finance", title: "무역보험·수출금융 지원", contentType: "policy", category: "reports", region: "한국", sourceName: officialSources.bizinfo.name, sourceUrl: officialSources.bizinfo.url },
  { slug: "kscc-policy-sichuan-foreign-investment", title: "쓰촨성 외국인 투자정책", contentType: "policy", category: "reports", region: "쓰촨성", sourceName: officialSources.sichuan.name, sourceUrl: officialSources.sichuan.url },
  { slug: "kscc-policy-chongqing-foreign-investment", title: "충칭시 외국인 투자정책", contentType: "policy", category: "reports", region: "충칭시", sourceName: officialSources.chongqing.name, sourceUrl: officialSources.chongqing.url },
  { slug: "kscc-policy-sichuan-chongqing-export", title: "중국 기업 해외진출 지원", contentType: "policy", category: "reports", region: "쓰촨성·충칭시", sourceName: officialSources.commerce.name, sourceUrl: officialSources.commerce.url },
  { slug: "kscc-policy-korea-china-business-events", title: "한중 비즈니스 행사·상담 지원", contentType: "policy", category: "reports", region: "한국·중국", sourceName: officialSources.kotra.name, sourceUrl: officialSources.kotra.url },

  { slug: "kscc-library-introduction-ko", title: "KSCC 소개서 (한국어)", contentType: "document", category: "presentations", documentKind: "KSCC 자체 제작", documentLanguage: "한국어" },
  { slug: "kscc-library-introduction-zh", title: "KSCC 소개서 (중국어)", contentType: "document", category: "presentations", documentKind: "KSCC 자체 제작", documentLanguage: "中文" },
  { slug: "kscc-library-sichuan-briefing", title: "쓰촨성 경제·산업 브리핑", contentType: "document", category: "reports", region: "쓰촨성", documentKind: "KSCC 자체 제작" },
  { slug: "kscc-library-chongqing-briefing", title: "충칭 경제·산업 브리핑", contentType: "document", category: "reports", region: "충칭시", documentKind: "KSCC 자체 제작" },
  { slug: "kscc-library-supplier-checklist", title: "중국 공급기업 조사 체크리스트", contentType: "document", category: "forms", documentKind: "KSCC 자체 제작" },
  { slug: "kscc-library-rfq-form", title: "수입 견적요청서(RFQ) 표준 양식", contentType: "document", category: "forms", documentKind: "KSCC 자체 제작" },
  { slug: "kscc-library-company-product-form", title: "기업·제품 소개서 등록 양식", contentType: "document", category: "forms", documentKind: "KSCC 자체 제작" },
  { slug: "kscc-library-business-consultation-form", title: "한중 비즈니스 상담 신청서", contentType: "document", category: "forms", documentKind: "KSCC 자체 제작" },
  { slug: "kscc-library-import-export-checklist", title: "수출입 필수서류 체크리스트", contentType: "document", category: "forms", documentKind: "KSCC 자체 제작" },
  { slug: "kscc-library-company-due-diligence-checklist", title: "기업실사·공장방문 체크리스트", contentType: "document", category: "forms", documentKind: "KSCC 자체 제작" },
];

const pendingNote = "검증 전 초안입니다. 원문 자료와 기준일을 확인하고 관리자가 검토한 뒤에만 게시하세요.";

export async function seedResourceCenterDrafts(): Promise<{ created: number; existing: number }> {
  let created = 0;
  let existing = 0;
  for (const seed of draftSeeds) {
    if (await storage.getPostBySlug(seed.slug)) {
      existing += 1;
      continue;
    }
    const post = await storage.createPost({
      postType: "resource",
      status: "draft",
      visibility: "public",
      slug: seed.slug,
      primaryLocale: "ko",
      tags: [seed.category, seed.contentType, ...(seed.region ? [seed.region] : []), ...(seed.industry ? [seed.industry] : [])],
      publishedAt: null,
    });
    try {
      await storage.upsertPostTranslation({
        postId: post.id,
        locale: "ko",
        title: seed.title,
        excerpt: pendingNote,
        content: pendingNote,
      });
      const meta: Array<[string, string]> = [
        [RESOURCE_META_KEYS.category, seed.category],
        [RESOURCE_META_KEYS.contentType, seed.contentType],
        [RESOURCE_META_KEYS.reviewStatus, "pending"],
        [RESOURCE_META_KEYS.resourceStatus, "검증 전 초안"],
      ];
      if (seed.region) meta.push([RESOURCE_META_KEYS.region, seed.region]);
      if (seed.industry) meta.push([RESOURCE_META_KEYS.industry, seed.industry]);
      if (seed.sourceName) meta.push([RESOURCE_META_KEYS.sourceName, seed.sourceName]);
      if (seed.sourceUrl) meta.push([RESOURCE_META_KEYS.sourceUrl, seed.sourceUrl]);
      if (seed.documentKind) meta.push([RESOURCE_META_KEYS.documentKind, seed.documentKind]);
      if (seed.documentLanguage) meta.push([RESOURCE_META_KEYS.documentLanguage, seed.documentLanguage]);
      for (const [key, value] of meta) await storage.setPostMeta(post.id, key, value);
      created += 1;
    } catch (error) {
      await storage.deletePost(post.id).catch(() => undefined);
      throw error;
    }
  }
  return { created, existing };
}
