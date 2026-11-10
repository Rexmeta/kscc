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
  { slug: "kscc-trade-required-documents", title: "수출입 필수 서류", contentType: "guide", category: "guides", region: "한국·중국", sourceName: officialSources.customs.name, sourceUrl: "https://www.customs.go.kr/kcs/cm/cntnts/cntntsView.do?cntntsId=817&mi=2819" },
  { slug: "kscc-trade-incoterms-2020", title: "인코텀즈 2020", contentType: "guide", category: "guides", region: "국제 거래", sourceName: "국제상업회의소(ICC)", sourceUrl: "https://iccwbo.org/resources-for-business/incoterms-rules/incoterms-2020" },
  { slug: "kscc-trade-korea-product-certification", title: "중국 제품 수입 시 한국 인증", contentType: "guide", category: "guides", region: "한국", sourceName: "국가기술표준원", sourceUrl: "https://www.kats.go.kr/content.do?cmsid=44" },
  { slug: "kscc-trade-china-market-certification", title: "중국 시장 진출 시 인증·등록", contentType: "guide", category: "guides", region: "중국", sourceName: "중국 국가인증인가감독관리위원회", sourceUrl: "https://www.cnca.gov.cn/hlwfw/ywzl/qzxcprz/ssgz/art/2026/art_5261f654e02d45edaf0805fb268c9fc9.html" },
  { slug: "kscc-trade-payment-risk", title: "무역대금 결제와 리스크", contentType: "guide", category: "guides", region: "한국·중국", sourceName: "한국무역보험공사", sourceUrl: "https://www.ksure.or.kr/rh-kr/cntnts/i-117/web.do" },
  { slug: "kscc-trade-international-logistics", title: "국제물류 및 운송 실무", contentType: "guide", category: "guides", region: "한국·중국", sourceName: officialSources.customs.name, sourceUrl: "https://www.customs.go.kr/kcs/cm/cntnts/cntntsView.do?cntntsId=818&mi=2820" },
  { slug: "kscc-trade-disputes-supplier-check", title: "무역 분쟁과 공급업체 검증", contentType: "guide", category: "guides", region: "한국·중국", sourceName: "중국 국가시장감독관리총국", sourceUrl: "https://www.gsxt.gov.cn/index.htm" },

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
const verifiedOn = "2026-11-10";
// Recheck before the next annual statistics cycle; this deadline never publishes a draft.
const regionalReviewDueAt = "2027-03-31";

type RegionalDraft = {
  titleKo: string;
  titleZh: string;
  excerptKo: string;
  excerptZh: string;
  contentKo: string;
  contentZh: string;
  sourceName: string;
  sourceUrl: string;
  sourcePublishedAt: string;
  dataAsOf: string;
};

const regionalDrafts: Record<string, RegionalDraft> = {
  "kscc-region-sichuan-overview": {
    titleKo: "쓰촨성 한눈에 보기",
    titleZh: "四川省概览",
    excerptKo: "쓰촨성 통계국의 2025년 통계공보를 바탕으로 경제 규모, 인구와 산업구조를 정리한 검토 전 자료입니다.",
    excerptZh: "依据四川省统计局发布的2025年统计公报，整理经济规模、人口和产业结构，供审核前参考。",
    sourceName: "쓰촨성 통계국·국가통계국 쓰촨조사총대",
    sourceUrl: "https://tjj.sc.gov.cn/scstjj/c112126/2026/3/17/8caa816f574b41718423ea0b128965ca.shtml",
    sourcePublishedAt: "2026-03-17",
    dataAsOf: "2025",
    contentKo: `지역 개요
쓰촨성은 중국 서부의 성급 행정구역이며, 청두를 성도이자 주요 서비스·산업 거점으로 둡니다. 아래 경제·인구 수치는 쓰촨성 통계국과 국가통계국 쓰촨조사총대의 2025년 통계공보 기준입니다.

핵심 지표
• 2025년 지역내총생산: 67,665.3억 위안. 단위: 억 위안. [출처 1]
• 2025년 지역내총생산 증가율: 5.5%. 단위: 전년 대비 %. [출처 1]
• 2025년 말 상주인구: 8,318만 명. 단위: 만 명. [출처 1]
• 2025년 산업별 GDP 구성: 1차 산업 8.5%, 2차 산업 34.4%, 3차 산업 57.1%. 단위: GDP 대비 %. [출처 1]

주요 산업과 시장 검토
2025년 통계공보의 산업·서비스업 지표를 읽을 때는 성 전체의 산업 비중과 개별 도시·산업단지의 투자 여건을 구분해야 합니다. 청두의 전자정보·장비제조, 몐양의 전자정보·첨단기술, 더양의 고급 에너지장비, 이빈의 동력전지·신에너지 산업은 각 지방정부의 산업 소개 자료에서 확인할 수 있습니다. 도시별 사업체 수요, 부지·인력 비용, 공급망 적합성은 이 지역 개요만으로 판단하지 말고 해당 도시와 산업단지의 최신 원문을 별도로 확인하세요.

자료 상태
관리자 검토 전 초안입니다. 전망이나 확인되지 않은 시장규모 수치는 포함하지 않았습니다.

출처 및 수치 확인
[출처 1] 쓰촨성 통계국·국가통계국 쓰촨조사총대, 《2025年四川省国民经济和社会发展统计公报》. 발표일: 2026-03-17. 데이터 기준연도: 2025. 확인일: ${verifiedOn}.
원문: https://tjj.sc.gov.cn/scstjj/c112126/2026/3/17/8caa816f574b41718423ea0b128965ca.shtml`,
    contentZh: `地区概况
四川省是中国西部的省级行政区，省会成都也是重要的服务业和产业中心。以下经济与人口数据依据四川省统计局、国家统计局四川调查总队发布的2025年统计公报。

核心指标
• 2025年地区生产总值：67,665.3亿元。单位：亿元。[来源1]
• 2025年地区生产总值同比增速：5.5%。单位：同比百分比。[来源1]
• 2025年末常住人口：8,318万人。单位：万人。[来源1]
• 2025年三次产业占GDP比重：第一产业8.5%、第二产业34.4%、第三产业57.1%。单位：占GDP百分比。[来源1]

主要产业与市场核查
阅读2025年统计公报中的产业和服务业指标时，应区分全省产业结构与单个城市、产业园区的投资条件。成都的电子信息与装备制造、绵阳的电子信息与高技术产业、德阳的高端能源装备、宜宾的动力电池与新能源产业，可在各地政府的产业介绍中核对。城市层面的企业需求、用地与用工成本、供应链匹配情况不能仅凭本概览判断，应另行查阅相关城市和园区的最新原文。

资料状态
管理员审核前的草稿。未加入预测或未经核实的市场规模数据。

来源与数据核验
[来源1] 四川省统计局、国家统计局四川调查总队，《2025年四川省国民经济和社会发展统计公报》。发布日期：2026-03-17。数据基准年：2025。核验日期：${verifiedOn}。
原文：https://tjj.sc.gov.cn/scstjj/c112126/2026/3/17/8caa816f574b41718423ea0b128965ca.shtml`,
  },
  "kscc-region-chongqing-overview": {
    titleKo: "충칭시 한눈에 보기",
    titleZh: "重庆市概览",
    excerptKo: "충칭시 통계국의 2025년 통계공보를 바탕으로 경제 규모, 인구와 산업구조를 정리한 검토 전 자료입니다.",
    excerptZh: "依据重庆市统计局发布的2025年统计公报，整理经济规模、人口和产业结构，供审核前参考。",
    sourceName: "충칭시 통계국·국가통계국 충칭조사총대",
    sourceUrl: "https://tjj.cq.gov.cn/zwgk_233/fdzdgknr/tjxx/sjzl_55471/tjgb_55472/202603/t20260326_15568538.html",
    sourcePublishedAt: "2026-03-26",
    dataAsOf: "2025",
    contentKo: `지역 개요
충칭시는 중국 서부의 직할시로, 제조업과 서비스업, 장강 수운 및 국제 복합운송 거점을 함께 갖춘 내륙 도시입니다. 아래 경제·인구 수치는 충칭시 통계국과 국가통계국 충칭조사총대가 발표한 2025년 통계공보 기준입니다.

핵심 지표
• 2025년 지역내총생산: 33,757.93억 위안. 단위: 억 위안. [출처 1]
• 2025년 지역내총생산 증가율: 5.3%. 단위: 전년 대비 %. [출처 1]
• 2025년 말 상주인구: 3,187.26만 명. 단위: 만 명. [출처 1]
• 2025년 산업별 GDP 구성: 1차 산업 6.3%, 2차 산업 34.9%, 3차 산업 58.8%. 단위: GDP 대비 %. [출처 1]
• 2025년 상주인구 도시화율: 73.02%. 단위: %. [출처 1]

주요 산업과 시장 검토
통계공보는 자동차·오토바이, 전자, 장비, 소재 등 제조업 분야의 연간 지표를 제공합니다. 산업단지별 주력 업종과 실제 사업 범위는 충칭시 경제정보위원회의 《重庆市产业园区产业地图（2025版）》을 확인하세요. 이 지도는 기업의 입지 검토를 위한 안내자료이며, 개별 사업의 인허가나 입주 가능성을 보장하는 자료가 아닙니다.

물류 관점
충칭의 내륙항, 공항, 철도, 도로 및 서부육해신통로는 서로 다른 운송경로를 구성합니다. 품목, 목적지, 환적 방식에 따라 실제 소요시간·운임·통관 조건을 운송사업자와 세관에 확인해야 합니다.

자료 상태
관리자 검토 전 초안입니다. 전망이나 확인되지 않은 시장규모 수치는 포함하지 않았습니다.

출처 및 수치 확인
[출처 1] 충칭시 통계국·국가통계국 충칭조사총대, 《2025年重庆市国民经济和社会发展统计公报》. 발표일: 2026-03-26. 데이터 기준연도: 2025. 확인일: ${verifiedOn}.
원문: https://tjj.cq.gov.cn/zwgk_233/fdzdgknr/tjxx/sjzl_55471/tjgb_55472/202603/t20260326_15568538.html`,
    contentZh: `地区概况
重庆市是中国西部的直辖市，兼具制造业、服务业、长江水运和国际多式联运枢纽功能。以下经济与人口数据依据重庆市统计局、国家统计局重庆调查总队发布的2025年统计公报。

核心指标
• 2025年地区生产总值：33,757.93亿元。单位：亿元。[来源1]
• 2025年地区生产总值同比增速：5.3%。单位：同比百分比。[来源1]
• 2025年末常住人口：3,187.26万人。单位：万人。[来源1]
• 2025年三次产业占GDP比重：第一产业6.3%、第二产业34.9%、第三产业58.8%。单位：占GDP百分比。[来源1]
• 2025年常住人口城镇化率：73.02%。单位：百分比。[来源1]

主要产业与市场核查
统计公报提供汽车、摩托车、电子、装备、材料等制造业领域的年度指标。园区主导产业和具体空间布局请查阅重庆市经济和信息化委员会发布的《重庆市产业园区产业地图（2025版）》。该地图用于企业选址参考，不构成具体项目的行政许可或入园保证。

物流视角
重庆的内河港口、机场、铁路、公路和西部陆海新通道构成不同运输路径。应根据商品、目的地和换装方式，向承运方及海关核实实际时效、费用和通关条件。

资料状态
管理员审核前的草稿。未加入预测或未经核实的市场规模数据。

来源与数据核验
[来源1] 重庆市统计局、国家统计局重庆调查总队，《2025年重庆市国民经济和社会发展统计公报》。发布日期：2026-03-26。数据基准年：2025。核验日期：${verifiedOn}。
原文：https://tjj.cq.gov.cn/zwgk_233/fdzdgknr/tjxx/sjzl_55471/tjgb_55472/202603/t20260326_15568538.html`,
  },
  "kscc-region-sichuan-city-industry-map": {
    titleKo: "쓰촨성 주요 도시·산업 안내",
    titleZh: "四川省重点城市与产业概览",
    excerptKo: "청두·몐양·더양·이빈의 산업 특성을 각 지방정부 자료로 정리했습니다. 정량 비교는 원문 통계 확인이 필요합니다.",
    excerptZh: "依据地方政府资料整理成都、绵阳、德阳、宜宾的产业特点；定量比较仍须核对原始统计资料。",
    sourceName: "쓰촨성 통계국 및 각 지방정부",
    sourceUrl: "https://tjj.sc.gov.cn/scstjj/c112126/2026/3/17/8caa816f574b41718423ea0b128965ca.shtml",
    sourcePublishedAt: "2026-03-17",
    dataAsOf: "2025",
    contentKo: `도시별 산업 개요
아래 내용은 지방정부의 산업 소개와 정책 자료를 바탕으로 한 정성적 분류입니다. 도시별 시장 규모, 기업 수, 생산능력 또는 전망 수치는 이 자료에서 제시하지 않습니다.

• 청두: 전자정보·소프트웨어 및 정보서비스, 장비제조 등 산업을 시 정부 자료에서 확인할 수 있습니다. 세부 산업단지와 투자 조건은 청두시의 최신 공식 자료를 확인하세요.
• 몐양: 시 정부는 전자정보, 첨단소재, 장비제조 등을 주요 산업으로 소개합니다. 과학기술·연구기관 관련 협력은 해당 기관과 지방정부 원문을 별도로 검토해야 합니다.
• 더양: 청두-더양 고급 에너지장비 산업 클러스터와 장비제조 기반을 관련 정부 자료에서 확인할 수 있습니다.
• 이빈: 시 정부 자료는 삼강신구를 중심으로 한 동력전지 산업 생태계와 신에너지 분야를 소개합니다.

시장 검토 방법
1. 해당 도시의 최신 통계공보에서 수치의 기준연도·단위·통계를 작성한 기관을 확인합니다.
2. 지방정부 산업 안내는 산업 방향 파악에 사용하고, 기업·생산능력·투자 인센티브는 개별 원문에서 다시 검증합니다.
3. 산업단지의 행정구역, 토지·환경 조건, 공급망과 물류 연결은 투자 전 관할 기관에 확인합니다.

자료 상태
관리자 검토 전 초안입니다. 확인되지 않은 도시별 정량 비교와 투자 전망은 포함하지 않았습니다.

출처 확인
확인일: ${verifiedOn}. 아래 자료에서 산업 분류를 확인했습니다. 이 글에는 해당 원문에서 확인되지 않은 정량 수치를 옮기지 않았습니다.
• 쓰촨성 통계국, 2025년 통계공보: https://tjj.sc.gov.cn/scstjj/c112126/2026/3/17/8caa816f574b41718423ea0b128965ca.shtml
• 청두시 정부, 2025년 정부업무보고: https://www.chengdu.gov.cn/gkml/cdsrmzfbgt/zfgzbg/1350116696467177472.shtml
• 몐양시 정부, 시정 소개: https://www.my.gov.cn/mysrmzf/c100130/zjmy.shtml
• 쓰촨성 정부, 국가 선진제조업 클러스터 자료: https://www.sc.gov.cn/10462/10464/10797/2024/12/18/55aa68c5623640ed95d1d5d72ee1b237.shtml
• 이빈시 정부, 신에너지 산업 소개: http://www.yibin.gov.cn/xxgk/rdgz/202604/t20260407_2217990.html`,
    contentZh: `重点城市产业概览
以下为依据地方政府产业介绍和政策资料整理的定性分类。本资料不提供城市层面的市场规模、企业数量、产能或预测数据。

• 成都：市政府资料介绍了电子信息、软件和信息服务、装备制造等产业。产业园区及投资条件请查阅成都市最新官方资料。
• 绵阳：市政府将电子信息、先进材料、装备制造等列为重点产业。科技和科研机构合作应另行核对相关机构及地方政府原文。
• 德阳：相关政府资料介绍了成德高端能源装备产业集群及装备制造基础。
• 宜宾：市政府资料介绍了以三江新区为核心的动力电池产业生态和新能源产业。

市场核查方法
1. 查阅相关城市最新统计公报，确认数据基准年、单位和统计发布机构。
2. 地方政府产业介绍用于了解产业方向；企业、产能和投资优惠应逐项核对原文。
3. 投资前向主管部门确认园区边界、土地与环境条件、供应链及物流连接。

资料状态
管理员审核前的草稿。未加入未经核实的城市定量比较和投资预测。

来源核验
核验日期：${verifiedOn}。产业分类依据下列资料；本文未转录这些原文无法确认的定量数据。
• 四川省统计局，2025年统计公报：https://tjj.sc.gov.cn/scstjj/c112126/2026/3/17/8caa816f574b41718423ea0b128965ca.shtml
• 成都市人民政府，2025年政府工作报告：https://www.chengdu.gov.cn/gkml/cdsrmzfbgt/zfgzbg/1350116696467177472.shtml
• 绵阳市人民政府，市情介绍：https://www.my.gov.cn/mysrmzf/c100130/zjmy.shtml
• 四川省人民政府，国家先进制造业集群资料：https://www.sc.gov.cn/10462/10464/10797/2024/12/18/55aa68c5623640ed95d1d5d72ee1b237.shtml
• 宜宾市人民政府，新能源产业介绍：http://www.yibin.gov.cn/xxgk/rdgz/202604/t20260407_2217990.html`,
  },
  "kscc-region-chongqing-industrial-zones": {
    titleKo: "충칭 주요 산업단지·산업 안내",
    titleZh: "重庆重点产业园区与产业概览",
    excerptKo: "충칭시 산업단지 산업지도와 2025년 통계공보에 근거한 입지 검토 자료입니다.",
    excerptZh: "依据重庆市产业园区产业地图和2025年统计公报整理的选址参考资料。",
    sourceName: "충칭시 경제정보위원회·충칭시 통계국",
    sourceUrl: "https://jjxxw.cq.gov.cn/zwgk_213/zcjd/wzjd/202601/t20260114_15318609.html",
    sourcePublishedAt: "2026-01-14",
    dataAsOf: "2025",
    contentKo: `산업단지별 산업 방향
충칭시 경제정보위원회의 《重庆市产业园区产业地图（2025版）》은 산업단지와 단지 내 그룹별 주력 산업을 안내합니다. 지도는 투자 입지 검토용 안내자료이며, 법률·강제 기준이나 개별 인허가를 대신하지 않습니다.

원문에서 확인되는 예시
• 량장신구 일부 권역: 인공지능·산업 소프트웨어, 신형 디스플레이·바이오·의료기기, 신에너지차 완성차·항공우주장비, 자동차·통신·전자기기 제조 등을 제시합니다.
• 서부과학성 충칭하이테크구 일부 권역: 구동모터·차량 통신 단말, 컴퓨터·통신·전자기기 제조, 고급 의료기기·저공경제 장비 등을 제시합니다.

입지 검토 시 주의
• 지도에 적힌 산업은 정부의 안내 방향입니다. 해당 구역의 입주 자격, 토지 범위와 환경 수용력은 프로젝트별로 확인하세요.
• 충칭시 통계공보의 시 전체 산업지표를 개별 단지의 실적으로 해석하지 마세요.
• 공급업체·구매자와 운송경로는 산업단지 관리기관 및 운송사업자에게 확인하세요.

자료 상태
관리자 검토 전 초안입니다. 미래 투자 수익·산업 성장 전망은 포함하지 않았습니다.

출처 및 확인
산업지도 발표일: 2026-01-04(시 정부 공개 보도), 정책 설명 게시일: 2026-01-14. 데이터 기준판: 2025. 확인일: ${verifiedOn}.
• 충칭시 경제정보위원회, 《重庆市产业园区产业地图（2025版）》 정책 설명: https://jjxxw.cq.gov.cn/zwgk_213/zcjd/wzjd/202601/t20260114_15318609.html
• 충칭시 정부, 산업지도 소개 및 권역별 산업 방향: https://www.cq.gov.cn/ywdt/jrcq/202601/t20260104_15285074.html
• 충칭시 통계국, 2025년 통계공보: https://tjj.cq.gov.cn/zwgk_233/fdzdgknr/tjxx/sjzl_55471/tjgb_55472/202603/t20260326_15568538.html`,
    contentZh: `园区产业方向
重庆市经济和信息化委员会发布的《重庆市产业园区产业地图（2025版）》介绍了产业园区及园区组团的主导产业。该地图用于投资选址参考，不替代法律、强制性标准或具体项目审批。

原文列举的方向
• 两江新区部分片区：人工智能与工业软件、新型显示与生物及医疗器械、新能源汽车整车与航空航天装备、汽车及通信和电子设备制造等。
• 西部科学城重庆高新区部分组团：驱动电机与车载通信终端、计算机通信和电子设备制造、高端医疗器械与低空装备等。

选址核查提示
• 地图列出的产业属于政府引导方向。项目入园资格、土地边界和环境承载条件须逐项确认。
• 不要把重庆市统计公报中的全市产业指标解释为某个园区的业绩。
• 供应商、采购方及运输路线应向园区管理机构和承运方核实。

资料状态
管理员审核前的草稿。未加入未来投资回报或产业增长预测。

来源与核验
产业地图发布日：2026-01-04（市政府公开报道）；政策说明发布日期：2026-01-14。数据版本：2025。核验日期：${verifiedOn}。
• 重庆市经济和信息化委员会，《重庆市产业园区产业地图（2025版）》政策说明：https://jjxxw.cq.gov.cn/zwgk_213/zcjd/wzjd/202601/t20260114_15318609.html
• 重庆市人民政府，产业地图及片区产业方向介绍：https://www.cq.gov.cn/ywdt/jrcq/202601/t20260104_15285074.html
• 重庆市统计局，2025年统计公报：https://tjj.cq.gov.cn/zwgk_233/fdzdgknr/tjxx/sjzl_55471/tjgb_55472/202603/t20260326_15568538.html`,
  },
  "kscc-region-chengdu-chongqing-economic-circle": {
    titleKo: "청두·충칭 경제권 개요",
    titleZh: "成渝地区双城经济圈概览",
    excerptKo: "2025년 성위(成渝) 지역 통계자료와 양 지역 정부의 협력 맥락을 구분해 정리한 초안입니다.",
    excerptZh: "依据2025年成渝地区统计资料，并区分双城经济圈统计口径与川渝两省市总体口径。",
    sourceName: "충칭시 통계국",
    sourceUrl: "https://tjj.cq.gov.cn/zwgk_233/fdzdgknr/tjxx/sjjd_55469/202606/t20260601_15718000_wap.html",
    sourcePublishedAt: "2026-06-01",
    dataAsOf: "2025",
    contentKo: `지역 범위와 협력
청두·충칭 경제권은 쓰촨성과 충칭시의 일부 지역으로 구성되는 성위(成渝) 지역 협력권입니다. 이 경제권의 통계와 쓰촨성·충칭시 전체를 합산한 통계는 범위가 다르므로 서로 바꾸어 해석하지 않아야 합니다.

확인된 경제 규모
• 2025년 성위 지역 쌍성경제권 지역내총생산: 90,536.09억 위안. 단위: 억 위안. [출처 1]
• 2025년 성위 지역 쌍성경제권 지역내총생산 증가율: 5.6%. 단위: 전년 대비 %. [출처 1]

사업 검토 관점
성위 지역은 두 중심도시와 주변 도시·산업의 연결을 전제로 시장을 살펴볼 수 있습니다. 다만 경제권 총량은 개별 도시의 수요나 특정 제품의 판매 가능성을 보여주는 지표가 아닙니다. 도시별 공식 통계, 통근·운송 연결, 산업단지별 주력 업종을 각각 확인하세요.

자료 상태
관리자 검토 전 초안입니다. 공식 통계공보의 범위·정의를 그대로 유지했으며 미래 전망은 제시하지 않습니다.

출처 및 수치 확인
[출처 1] 충칭시 통계국, 《成渝地区双城经济圈：经济总量突破九万亿 发展能级实现新提升》. 게시일: 2026-06-01. 데이터 기준연도: 2025. 확인일: ${verifiedOn}.
원문: https://tjj.cq.gov.cn/zwgk_233/fdzdgknr/tjxx/sjjd_55469/202606/t20260601_15718000_wap.html`,
    contentZh: `区域范围与协作
成渝地区双城经济圈是由四川省和重庆市部分地区构成的区域合作范围。该经济圈统计口径与四川省、重庆市全域合计口径并不相同，不应混为一谈。

已核实的经济规模
• 2025年成渝地区双城经济圈地区生产总值：90,536.09亿元。单位：亿元。[来源1]
• 2025年成渝地区双城经济圈地区生产总值同比增速：5.6%。单位：同比百分比。[来源1]

市场核查视角
可从两座中心城市与周边城市、产业之间的联系出发考察成渝地区。但经济圈总量不能直接说明单个城市的需求或某类产品的销售可能性。请分别核对城市官方统计、通勤与运输联系以及园区主导产业。

资料状态
管理员审核前的草稿。保持官方统计的范围和定义，不提供未来预测。

来源与数据核验
[来源1] 重庆市统计局，《成渝地区双城经济圈：经济总量突破九万亿 发展能级实现新提升》。发布日期：2026-06-01。数据基准年：2025。核验日期：${verifiedOn}。
原文：https://tjj.cq.gov.cn/zwgk_233/fdzdgknr/tjxx/sjjd_55469/202606/t20260601_15718000_wap.html`,
  },
  "kscc-region-industry-ecosystem": {
    titleKo: "쓰촨·충칭 주요 산업 생태계",
    titleZh: "四川与重庆重点产业生态",
    excerptKo: "2025년 통계공보에서 산업 방향과 증가율을 분리해 확인할 수 있도록 정리한 초안입니다.",
    excerptZh: "依据两地2025年统计公报整理产业方向及部分同比指标，供审核前参考。",
    sourceName: "쓰촨성 통계국·충칭시 통계국",
    sourceUrl: "https://tjj.sc.gov.cn/scstjj/c112126/2026/3/17/8caa816f574b41718423ea0b128965ca.shtml",
    sourcePublishedAt: "2026-03-17",
    dataAsOf: "2025",
    contentKo: `산업 생태계 개요
쓰촨성은 전자정보, 장비제조, 첨단소재, 에너지·식품 등 폭넓은 산업 기반을 통계공보와 지방정부 자료에서 확인할 수 있습니다. 충칭시는 자동차·오토바이, 전자, 장비제조와 소재 산업을 통계공보에서 별도로 다룹니다. 산업 명칭은 공고된 통계 분류를 따르며 두 지역의 집계 기준이 완전히 같다고 가정하지 않습니다.

2025년 공식 산업 지표
• 쓰촨성 규모 이상 공업 증가율: 6.5%. 단위: 전년 대비 %. [출처 1]
• 충칭 자동차산업 증가율: 12.6%. 단위: 전년 대비 %. [출처 2]
• 충칭 오토바이산업 증가율: 18.4%. 단위: 전년 대비 %. [출처 2]
• 충칭 전자산업 증가율: 0.6%. 단위: 전년 대비 %. [출처 2]
• 충칭 장비산업 증가율: 8.5%. 단위: 전년 대비 %. [출처 2]

시장 검토에 사용할 때
위 증가율은 2025년 한 해 동안 해당 지역·통계 분류에서 집계한 값입니다. 다른 지역이나 세부 제품군과 단순 비교하지 말고, 기업 단위의 실적 또는 향후 성장 전망으로 해석하지 마세요. 제품별 수요·공급, 투자 여건, 공급망 협력은 별도 원문과 기업 자료를 확인해야 합니다.

자료 상태
관리자 검토 전 초안입니다. 아래 통계는 실적 지표이며 예측이 아닙니다.

출처 및 수치 확인
[출처 1] 쓰촨성 통계국·국가통계국 쓰촨조사총대, 《2025年四川省国民经济和社会发展统计公报》. 발표일: 2026-03-17. 데이터 기준연도: 2025. 확인일: ${verifiedOn}.
원문: https://tjj.sc.gov.cn/scstjj/c112126/2026/3/17/8caa816f574b41718423ea0b128965ca.shtml
[출처 2] 충칭시 통계국·국가통계국 충칭조사총대, 《2025年重庆市国民经济和社会发展统计公报》. 발표일: 2026-03-26. 데이터 기준연도: 2025. 확인일: ${verifiedOn}.
원문: https://tjj.cq.gov.cn/zwgk_233/fdzdgknr/tjxx/sjzl_55471/tjgb_55472/202603/t20260326_15568538.html`,
    contentZh: `产业生态概况
四川省的产业基础涵盖电子信息、装备制造、先进材料、能源和食品等领域，可从统计公报及地方政府资料核对。重庆市统计公报则分别列出汽车、摩托车、电子、装备制造和材料等产业。产业名称遵循公报的统计分类，不假定两地统计口径完全一致。

2025年官方产业指标
• 四川省规模以上工业同比增速：6.5%。单位：同比百分比。[来源1]
• 重庆汽车产业同比增速：12.6%。单位：同比百分比。[来源2]
• 重庆摩托车产业同比增速：18.4%。单位：同比百分比。[来源2]
• 重庆电子产业同比增速：0.6%。单位：同比百分比。[来源2]
• 重庆装备产业同比增速：8.5%。单位：同比百分比。[来源2]

市场使用说明
以上增速是相关地区和统计分类在2025年全年的实际指标。不要与其他地区或更细分产品类别直接比较，也不要解释为单个企业业绩或未来增长预测。商品需求与供给、投资条件和供应链合作须另行核对原始资料及企业信息。

资料状态
管理员审核前的草稿。所列数据为实际统计指标，不是预测。

来源与数据核验
[来源1] 四川省统计局、国家统计局四川调查总队，《2025年四川省国民经济和社会发展统计公报》。发布日期：2026-03-17。数据基准年：2025。核验日期：${verifiedOn}。
原文：https://tjj.sc.gov.cn/scstjj/c112126/2026/3/17/8caa816f574b41718423ea0b128965ca.shtml
[来源2] 重庆市统计局、国家统计局重庆调查总队，《2025年重庆市国民经济和社会发展统计公报》。发布日期：2026-03-26。数据基准年：2025。核验日期：${verifiedOn}。
原文：https://tjj.cq.gov.cn/zwgk_233/fdzdgknr/tjxx/sjzl_55471/tjgb_55472/202603/t20260326_15568538.html`,
  },
  "kscc-region-logistics-infrastructure": {
    titleKo: "쓰촨·충칭 물류·교통 인프라",
    titleZh: "四川与重庆物流交通基础设施",
    excerptKo: "각 지역 통계국의 2025년 통계공보에서 화물·항만·공항 지표를 발췌한 초안입니다.",
    excerptZh: "依据两地统计局发布的2025年统计公报整理货运、港口和机场指标。",
    sourceName: "쓰촨성 통계국·충칭시 통계국",
    sourceUrl: "https://tjj.sc.gov.cn/scstjj/c112126/2026/3/17/8caa816f574b41718423ea0b128965ca.shtml",
    sourcePublishedAt: "2026-03-17",
    dataAsOf: "2025",
    contentKo: `물류 네트워크
쓰촨성 통계공보는 도로·철도·수운 화물 및 항만 지표를, 충칭시 통계공보는 철도·도로·수운·항공 화물과 내륙항 지표를 제공합니다. 두 지역의 운송 범위와 집계 정의가 다를 수 있으므로 아래 수치를 지역 간 직접 비교하지 마세요.

쓰촨성 — 2025년 지표
• 화물 운송량: 214,301.4만 톤. 단위: 만 톤. [출처 1]
• 항만 화물 처리량: 5,027.3만 톤. 단위: 만 톤. [출처 1]
• 항만 컨테이너 처리량: 40.7만 표준 컨테이너(TEU). 단위: 만 TEU. [출처 1]
• 연말 고속도로 개통 연장: 1.1만 km 초과. 단위: km. [출처 1]

충칭시 — 2025년 지표
• 화물 운송량: 142,121.45만 톤. 단위: 만 톤. [출처 2]
• 내륙항 화물 처리량: 24,516.32만 톤. 단위: 만 톤. [출처 2]
• 공항 화물 처리량: 54.94만 톤. 단위: 만 톤. [출처 2]
• 국제 표준 컨테이너 처리량: 225.03만 TEU. 철도 처리량은 78.15만 TEU. 단위: 만 TEU. [출처 2]
• 서부육해신통로: 2025년 공보는 127개 국가·지역, 584개 항만 연결을 기록합니다. 단위: 국가·지역 및 항만 수. [출처 2]

실무 확인
통계공보의 연간 총량은 특정 노선의 운임·운송일수나 개별 기업이 이용할 수 있는 용량을 뜻하지 않습니다. 견적을 받을 때 출발지·도착지, 품목, 컨테이너 규격, 위험물·검역 조건, 환적과 통관 책임을 구체적으로 전달하세요.

자료 상태
관리자 검토 전 초안입니다. 노선 시간과 비용에 대한 예측은 포함하지 않았습니다.

출처 및 수치 확인
[출처 1] 쓰촨성 통계국·국가통계국 쓰촨조사총대, 《2025年四川省国民经济和社会发展统计公报》. 발표일: 2026-03-17. 데이터 기준연도: 2025. 확인일: ${verifiedOn}.
원문: https://tjj.sc.gov.cn/scstjj/c112126/2026/3/17/8caa816f574b41718423ea0b128965ca.shtml
[출처 2] 충칭시 통계국·국가통계국 충칭조사총대, 《2025年重庆市国民经济和社会发展统计公报》. 발표일: 2026-03-26. 데이터 기준연도: 2025. 확인일: ${verifiedOn}.
원문: https://tjj.cq.gov.cn/zwgk_233/fdzdgknr/tjxx/sjzl_55471/tjgb_55472/202603/t20260326_15568538.html`,
    contentZh: `物流网络
四川省统计公报提供公路、铁路、水运货运和港口指标；重庆市统计公报提供铁路、公路、水运、航空货运及内河港口指标。两地运输范围和统计定义可能不同，因此不要直接横向比较以下数据。

四川省 — 2025年指标
• 货物运输量：214,301.4万吨。单位：万吨。[来源1]
• 港口货物吞吐量：5,027.3万吨。单位：万吨。[来源1]
• 港口集装箱吞吐量：40.7万标准箱（TEU）。单位：万TEU。[来源1]
• 年末高速公路通车里程：超过1.1万公里。单位：公里。[来源1]

重庆市 — 2025年指标
• 货物运输量：142,121.45万吨。单位：万吨。[来源2]
• 内河港口货物吞吐量：24,516.32万吨。单位：万吨。[来源2]
• 空港货物吞吐量：54.94万吨。单位：万吨。[来源2]
• 国际标准集装箱吞吐量：225.03万TEU；其中铁路吞吐量为78.15万TEU。单位：万TEU。[来源2]
• 西部陆海新通道：2025年公报记录通达127个国家和地区、584个港口。单位：国家和地区数、港口数。[来源2]

实务核对
统计公报的年度总量不代表某条线路的运费、运输时长或单个企业可使用的运力。询价时请提供起运地与目的地、商品、集装箱规格、危险品或检疫要求、换装方式及通关责任方。

资料状态
管理员审核前的草稿。未提供线路时效或费用预测。

来源与数据核验
[来源1] 四川省统计局、国家统计局四川调查总队，《2025年四川省国民经济和社会发展统计公报》。发布日期：2026-03-17。数据基准年：2025。核验日期：${verifiedOn}。
原文：https://tjj.sc.gov.cn/scstjj/c112126/2026/3/17/8caa816f574b41718423ea0b128965ca.shtml
[来源2] 重庆市统计局、国家统计局重庆调查总队，《2025年重庆市国民经济和社会发展统计公报》。发布日期：2026-03-26。数据基准年：2025。核验日期：${verifiedOn}。
原文：https://tjj.cq.gov.cn/zwgk_233/fdzdgknr/tjxx/sjzl_55471/tjgb_55472/202603/t20260326_15568538.html`,
  },
};

async function writeRegionalDraft(postId: string, draft: RegionalDraft): Promise<void> {
  await storage.upsertPostTranslation({
    postId,
    locale: "ko",
    title: draft.titleKo,
    excerpt: draft.excerptKo,
    content: draft.contentKo,
  });
  await storage.upsertPostTranslation({
    postId,
    locale: "zh",
    title: draft.titleZh,
    excerpt: draft.excerptZh,
    content: draft.contentZh,
  });
  await storage.setPostMeta(postId, RESOURCE_META_KEYS.sourceName, draft.sourceName);
  await storage.setPostMeta(postId, RESOURCE_META_KEYS.sourceUrl, draft.sourceUrl);
  await storage.setPostMeta(postId, RESOURCE_META_KEYS.sourcePublishedAt, draft.sourcePublishedAt);
  await storage.setPostMeta(postId, RESOURCE_META_KEYS.dataAsOf, draft.dataAsOf);
  await storage.setPostMeta(postId, RESOURCE_META_KEYS.reviewDueAt, regionalReviewDueAt);
  await storage.setPostMeta(postId, RESOURCE_META_KEYS.lastVerifiedAt, verifiedOn);
  await storage.setPostMeta(postId, RESOURCE_META_KEYS.resourceStatus, "관리자 검토 전 초안");
  await storage.setPostMeta(postId, RESOURCE_META_KEYS.reviewStatus, "pending");
}

export async function seedResourceCenterDrafts(): Promise<{ created: number; existing: number }> {
  let created = 0;
  let existing = 0;
  for (const seed of draftSeeds) {
    const regionalDraft = regionalDrafts[seed.slug];
    const existingPost = await storage.getPostBySlug(seed.slug);
    if (existingPost) {
      if (regionalDraft && existingPost.postType === "resource" && existingPost.status === "draft") {
        const translations = await storage.getPostTranslations(existingPost.id);
        const existingKo = translations.find((translation) => translation.locale === "ko");
        const existingZh = translations.find((translation) => translation.locale === "zh");
        const koIsSeedContent = existingKo?.content === pendingNote
          || (existingKo?.title === regionalDraft.titleKo && existingKo.content === regionalDraft.contentKo);
        const zhIsSeedContent = !existingZh
          || existingZh.content === pendingNote
          || (existingZh.title === regionalDraft.titleZh && existingZh.content === regionalDraft.contentZh);
        if (koIsSeedContent && zhIsSeedContent) {
          await writeRegionalDraft(existingPost.id, regionalDraft);
        }
      }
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
      if (regionalDraft) {
        await writeRegionalDraft(post.id, regionalDraft);
      } else {
        await storage.upsertPostTranslation({
          postId: post.id,
          locale: "ko",
          title: seed.title,
          excerpt: pendingNote,
          content: pendingNote,
        });
      }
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
      if (regionalDraft) {
        meta.push(
          [RESOURCE_META_KEYS.sourceName, regionalDraft.sourceName],
          [RESOURCE_META_KEYS.sourceUrl, regionalDraft.sourceUrl],
          [RESOURCE_META_KEYS.sourcePublishedAt, regionalDraft.sourcePublishedAt],
          [RESOURCE_META_KEYS.dataAsOf, regionalDraft.dataAsOf],
          [RESOURCE_META_KEYS.reviewDueAt, regionalReviewDueAt],
          [RESOURCE_META_KEYS.lastVerifiedAt, verifiedOn],
          [RESOURCE_META_KEYS.resourceStatus, "관리자 검토 전 초안"],
        );
      }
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
