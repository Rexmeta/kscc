import { count } from "drizzle-orm";
import {
  memberServiceOrganizationLocalizations,
  memberServiceOrganizations,
  memberServiceReviewAudits,
} from "@shared/schema";
import { db } from "./db";

const SOURCE_SYSTEM = "user_curated_korea_china_directory_v1";

type Locale = "ko" | "en" | "zh";

type SeedOrganization = {
  key: string;
  category: string;
  websiteUrl: string | null;
  sourceUrl: string;
  verificationStatus: "verified_official" | "verified_register";
  names: Record<Locale, string>;
  summaries: Record<Locale, string>;
};

const organizations: SeedOrganization[] = [
  {
    key: "kccci",
    category: "경제·비즈니스",
    websiteUrl: "https://www.kccci.kr/kr/",
    sourceUrl: "https://www.kccci.kr/kr/activity/",
    verificationStatus: "verified_official",
    names: {
      ko: "한국중화총상회 (KCCCI)",
      en: "Korea Chinese Chamber of Commerce and Industry (KCCCI)",
      zh: "韩国中华总商会（KCCCI）",
    },
    summaries: {
      ko: "한국 내 화교·화상 및 중국계 기업 네트워크를 기반으로 경제·무역·문화 교류를 지원합니다.",
      en: "Supports economic, trade, and cultural exchange through a network of overseas Chinese merchants and Chinese-affiliated companies in Korea.",
      zh: "以在韩华侨、华商及中资企业网络为基础，促进经济、贸易与文化交流。",
    },
  },
  {
    key: "kscc",
    category: "경제·비즈니스",
    websiteUrl: "https://kscc.kr/",
    sourceUrl: "https://kscc.kr/",
    verificationStatus: "verified_official",
    names: {
      ko: "한국 사천-충칭 총상회 (KSCC)",
      en: "Korea Sichuan-Chongqing Chamber of Commerce (KSCC)",
      zh: "韩国四川重庆总商会（KSCC）",
    },
    summaries: {
      ko: "한국과 중국 쓰촨성·충칭시 간 경제·무역·문화 교류, 기업 매칭 및 시장 진출을 지원합니다.",
      en: "Supports economic, trade, and cultural exchange, business matching, and market entry between Korea and Sichuan and Chongqing, China.",
      zh: "促进韩国与中国四川省、重庆市之间的经济、贸易和文化交流，并支持企业对接与市场拓展。",
    },
  },
  {
    key: "korea-china-economic-association",
    category: "경제·비즈니스",
    websiteUrl: null,
    sourceUrl: "https://kr.china-embassy.gov.cn/kor/sgxx/202603/t20260303_11867901.htm",
    verificationStatus: "verified_register",
    names: {
      ko: "사단법인 한중경제협회",
      en: "Korea-China Economic Association",
      zh: "韩中经济协会",
    },
    summaries: {
      ko: "한중 경제·무역 협력과 민간 경제 교류를 지원합니다.",
      en: "Supports Korea-China economic and trade cooperation and private-sector economic exchange.",
      zh: "促进韩中经济贸易合作与民间经济交流。",
    },
  },
  {
    key: "kcea",
    category: "경제·비즈니스",
    websiteUrl: "https://korchnea.com/",
    sourceUrl: "https://korchnea.com/",
    verificationStatus: "verified_official",
    names: {
      ko: "사단법인 한중기업가협회 (KCEA)",
      en: "Korea-China Entrepreneurs Association (KCEA)",
      zh: "韩中企业家协会（KCEA）",
    },
    summaries: {
      ko: "양국 기업 네트워크, 비즈니스 매칭, 한국 기업의 중국 진출을 지원합니다.",
      en: "Supports bilateral business networks, business matching, and Korean companies entering the Chinese market.",
      zh: "促进两国企业网络与商务对接，并支持韩国企业进入中国市场。",
    },
  },
  {
    key: "kapea",
    category: "경제·비즈니스",
    websiteUrl: "https://kapea.kr/",
    sourceUrl: "https://kapea.kr/",
    verificationStatus: "verified_official",
    names: {
      ko: "사단법인 한국아태경제협회",
      en: "Korea Asia-Pacific Economic Association",
      zh: "韩国亚太经济协会",
    },
    summaries: {
      ko: "한중민간경제협력포럼을 기반으로 중국 지방정부·기업과 경제협력포럼을 운영합니다.",
      en: "Operates economic cooperation forums with Chinese local governments and companies through the Korea-China Private Economic Cooperation Forum.",
      zh: "以韩中民间经济合作论坛为基础，与中国地方政府和企业开展经济合作论坛。",
    },
  },
  {
    key: "korea-china-exchange-association",
    category: "교류·협력",
    websiteUrl: "https://korchi.org/",
    sourceUrl: "https://korchi.org/?act=info.page&pcode=sub1_2",
    verificationStatus: "verified_official",
    names: {
      ko: "사단법인 한중교류협회",
      en: "Korea-China Exchange Association",
      zh: "韩中交流协会",
    },
    summaries: {
      ko: "경제·문화 등 한중 민간교류와 협력을 추진하는 외교부 승인 비영리 외교단체입니다.",
      en: "A Ministry of Foreign Affairs-approved nonprofit organization promoting private-sector Korea-China exchange and cooperation in economic and cultural fields.",
      zh: "经韩国外交部批准设立的非营利外交团体，推动经济、文化等领域的韩中民间交流与合作。",
    },
  },
  {
    key: "korea-china-global-association",
    category: "교류·협력",
    websiteUrl: "https://kcglobal.or.kr/",
    sourceUrl: "https://kcglobal.or.kr/page/about-us.php",
    verificationStatus: "verified_official",
    names: {
      ko: "사단법인 한중글로벌협회",
      en: "Korea-China Global Association",
      zh: "韩中全球协会",
    },
    summaries: {
      ko: "경제·사회·문화 교류, 기업 진출, 지방정부 연결과 포럼을 운영합니다.",
      en: "Organizes economic, social, and cultural exchange, business expansion, local-government connections, and forums.",
      zh: "开展经济、社会与文化交流，支持企业拓展、地方政府对接及论坛活动。",
    },
  },
  {
    key: "korea-china-friendship-federation",
    category: "교류·협력",
    websiteUrl: "https://kcglobal.or.kr/page/federation.php",
    sourceUrl: "https://kcglobal.or.kr/page/federation.php",
    verificationStatus: "verified_official",
    names: {
      ko: "한중우호연합총회",
      en: "Korea-China Friendship Federation",
      zh: "韩中友好联合总会",
    },
    summaries: {
      ko: "여러 한중 우호 사회단체가 참여하는 연합 네트워크입니다.",
      en: "A joint network of civic organizations dedicated to friendship between Korea and China.",
      zh: "由多个韩中友好社会团体共同参与的联合网络。",
    },
  },
  {
    key: "korea-china-friendship-association",
    category: "교류·협력",
    websiteUrl: "http://www.korea-china.or.kr/",
    sourceUrl: "https://bizno.net/article/1048204717",
    verificationStatus: "verified_register",
    names: {
      ko: "사단법인 한중우호협회",
      en: "Korea-China Friendship Association",
      zh: "韩中友好协会",
    },
    summaries: {
      ko: "한중 우호, 민간외교 및 청년교류를 추진하는 외교부 소관 비영리법인입니다.",
      en: "A nonprofit organization under the Ministry of Foreign Affairs that promotes Korea-China friendship, civic diplomacy, and youth exchange.",
      zh: "韩国外交部主管的非营利法人，推动韩中友好、民间外交及青年交流。",
    },
  },
  {
    key: "korea-china-city-friendship-association",
    category: "교류·협력",
    websiteUrl: null,
    sourceUrl: "https://www.nicebizinfo.com/ep/EP0100M002GE.nice?kiscode=HR3680",
    verificationStatus: "verified_register",
    names: {
      ko: "사단법인 한중도시우호협회",
      en: "Korea-China City Friendship Association",
      zh: "韩中城市友好协会",
    },
    summaries: {
      ko: "한국과 중국의 도시 및 지방정부 간 교류와 협력을 지원합니다.",
      en: "Supports exchange and cooperation between cities and local governments in Korea and China.",
      zh: "支持韩国与中国城市及地方政府之间的交流与合作。",
    },
  },
  {
    key: "korea-china-education-exchange-association",
    category: "문화·교육",
    websiteUrl: "https://www.kochina.or.kr/",
    sourceUrl: "https://www.kochina.or.kr/",
    verificationStatus: "verified_official",
    names: {
      ko: "사단법인 한중교육교류협회",
      en: "Korea-China Education Exchange Association",
      zh: "韩中教育交流协会",
    },
    summaries: {
      ko: "한국·중국 대학 및 교육기관 교류와 유학·교육 네트워크를 지원합니다.",
      en: "Supports university and educational-institution exchange, study-abroad programs, and education networks between Korea and China.",
      zh: "促进韩中大学及教育机构交流，并支持留学与教育网络建设。",
    },
  },
  {
    key: "korea-china-cultural-friendship-association",
    category: "문화·교육",
    websiteUrl: "https://www.mcst.go.kr/site/s_data/corpNaru/corpView.jsp?pSeq=1221",
    sourceUrl: "https://www.mcst.go.kr/site/s_data/corpNaru/corpView.jsp?pSeq=1221",
    verificationStatus: "verified_register",
    names: {
      ko: "사단법인 한중문화우호협회",
      en: "Korea-China Cultural Friendship Association",
      zh: "韩中文化友好协会",
    },
    summaries: {
      ko: "한중 문화·예술·청소년·학술 교류를 추진하는 문체부 등록 비영리법인입니다.",
      en: "A registered nonprofit organization promoting Korea-China exchange in culture, arts, youth, and academia.",
      zh: "在韩国文化体育观光部登记的非营利法人，推动韩中文化、艺术、青年及学术交流。",
    },
  },
  {
    key: "kccea",
    category: "문화·교육",
    websiteUrl: "http://kccea.com/",
    sourceUrl: "https://www.saramin.co.kr/zf_user/company-info/view/csn/SkhmUkcvYStiR0VuMjJ4emUraWdsQT09/company_nm/%28%EC%82%AC%29%ED%95%9C%EC%A4%91%EA%B2%BD%EC%A0%9C%EB%AC%B8%ED%99%94%EA%B5%90%EC%9C%A1%ED%98%91%ED%9A%8C",
    verificationStatus: "verified_register",
    names: {
      ko: "사단법인 한중경제문화교육협회",
      en: "Korea-China Economy, Culture and Education Association",
      zh: "韩中经济文化教育协会",
    },
    summaries: {
      ko: "한중 민간협력, 교육·문화교류 및 중국어 관련 사업을 추진합니다.",
      en: "Promotes private-sector Korea-China cooperation, educational and cultural exchange, and Chinese-language programs.",
      zh: "推动韩中民间合作、教育文化交流及中文相关项目。",
    },
  },
  {
    key: "korea-china-beauty-industry-association",
    category: "산업",
    websiteUrl: "https://k-beauty.or.kr/",
    sourceUrl: "https://k-beauty.or.kr/aboutus",
    verificationStatus: "verified_official",
    names: {
      ko: "사단법인 한중뷰티산업협회",
      en: "Korea-China Beauty Industry Association",
      zh: "韩中美业协会",
    },
    summaries: {
      ko: "한중 뷰티산업 교류, 회원사 경제교류, 중국 진출 및 투자유치를 지원합니다.",
      en: "Supports beauty-industry exchange, member-company economic cooperation, market entry into China, and investment attraction.",
      zh: "促进韩中美容产业交流、会员企业经济合作，并支持进入中国市场与吸引投资。",
    },
  },
  {
    key: "korea-china-law-association",
    category: "법률·연구",
    websiteUrl: "https://www.kochilaw.or.kr/",
    sourceUrl: "https://www.kochilaw.or.kr/",
    verificationStatus: "verified_official",
    names: {
      ko: "한중법학회",
      en: "Korea-China Law Association",
      zh: "韩中法学会",
    },
    summaries: {
      ko: "중국법 연구, 법률 전문가 교류, 중국법제포럼 및 학술활동을 수행합니다.",
      en: "Conducts research on Chinese law, legal-professional exchange, China law forums, and academic activities.",
      zh: "开展中国法研究、法律专家交流、中国法制论坛及学术活动。",
    },
  },
  {
    key: "korean-association-contemporary-china-studies",
    category: "법률·연구",
    websiteUrl: "https://www.mcst.go.kr/kor/s_data/corpNaru/corpView.jsp?pSeq=1188",
    sourceUrl: "https://www.mcst.go.kr/kor/s_data/corpNaru/corpView.jsp?pSeq=1188",
    verificationStatus: "verified_register",
    names: {
      ko: "사단법인 한국현대중국연구회",
      en: "Korean Association for Contemporary China Studies",
      zh: "韩国现代中国研究会",
    },
    summaries: {
      ko: "중국 관련 학술·문화 연구와 한중 문화교류를 수행하는 문체부 등록 법인입니다.",
      en: "A registered organization conducting academic and cultural research on China and Korea-China cultural exchange.",
      zh: "在韩国文化体育观光部登记的法人，开展中国相关学术文化研究及韩中文化交流。",
    },
  },
  {
    key: "korea-overseas-chinese-federation",
    category: "경제·비즈니스",
    websiteUrl: null,
    sourceUrl: "https://www.bizno.net/article/2998001182",
    verificationStatus: "verified_register",
    names: {
      ko: "한국화교화인연합총회",
      en: "Federation of Overseas Chinese in Korea",
      zh: "韩国华侨华人联合总会",
    },
    summaries: {
      ko: "한국에 거주하는 화교·화인의 교류와 협력을 위한 민간 네트워크입니다.",
      en: "A civic network for exchange and cooperation among overseas Chinese communities residing in Korea.",
      zh: "面向居住在韩国的华侨华人，促进交流与合作的民间网络。",
    },
  },
];

/**
 * Restore only the approved baseline directory when an environment has no
 * member-service organizations at all. Existing data is never changed.
 */
export async function ensureKoreaChinaDirectory(): Promise<number> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ total: count() })
      .from(memberServiceOrganizations);

    if ((current?.total ?? 0) > 0) return 0;

    const now = new Date();
    const inserted = await tx
      .insert(memberServiceOrganizations)
      .values(organizations.map((organization) => ({
        sourceSystem: SOURCE_SYSTEM,
        sourceRecordKey: organization.key,
        organizationType: organization.category,
        baseCountry: "KR",
        summaryKo: organization.summaries.ko,
        websiteUrl: organization.websiteUrl,
        verificationStatus: organization.verificationStatus,
        sourceType: "user_supplied_reference",
        sourceUrl: organization.sourceUrl,
        lastVerifiedAt: now,
        nextReviewAt: new Date(
          now.getTime()
          + (organization.verificationStatus === "verified_register" ? 365 : 180)
          * 24 * 60 * 60 * 1000,
        ),
        reviewNote: "사용자가 승인한 한중기관 초기 공개 목록",
        isActive: true,
        publicApproved: true,
      })))
      .onConflictDoNothing({
        target: [
          memberServiceOrganizations.sourceSystem,
          memberServiceOrganizations.sourceRecordKey,
        ],
      })
      .returning({
        id: memberServiceOrganizations.id,
        sourceRecordKey: memberServiceOrganizations.sourceRecordKey,
        sourceUrl: memberServiceOrganizations.sourceUrl,
        verificationStatus: memberServiceOrganizations.verificationStatus,
      });

    if (inserted.length === 0) return 0;

    const insertedByKey = new Map(
      inserted.map((organization) => [organization.sourceRecordKey, organization]),
    );
    const localizations = organizations.flatMap((organization) => {
      const insertedOrganization = insertedByKey.get(organization.key);
      if (!insertedOrganization) return [];

      return (["ko", "en", "zh"] as const).map((locale) => ({
        organizationId: insertedOrganization.id,
        locale,
        officialName: organization.names[locale],
        displayName: organization.names[locale],
        summary: organization.summaries[locale],
        isOfficial: locale === "ko",
      }));
    });

    await tx
      .insert(memberServiceOrganizationLocalizations)
      .values(localizations)
      .onConflictDoNothing({
        target: [
          memberServiceOrganizationLocalizations.organizationId,
          memberServiceOrganizationLocalizations.locale,
        ],
      });

    await tx.insert(memberServiceReviewAudits).values(inserted.map((organization) => ({
      organizationId: organization.id,
      decision: "seed_publish",
      evidenceUrl: organization.sourceUrl,
      verificationDate: now,
      publicApproved: true,
      note: "운영 DB가 비어 있어 사용자 승인 초기 목록을 복구",
      beforeState: { publicApproved: false },
      afterState: {
        publicApproved: true,
        isActive: true,
        verificationStatus: organization.verificationStatus,
      },
    })));

    return inserted.length;
  });
}