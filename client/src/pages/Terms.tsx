import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import { ArrowLeft } from 'lucide-react';
import { CURRENT_TERMS_VERSION, POLICY_EFFECTIVE_DATE } from '@shared/policies';
import { useLanguage } from '@/contexts/LanguageContext';
import type { Language } from '@/lib/i18n';

const localizedTerms: Record<Exclude<Language, 'ko'>, {
  title: string;
  subtitle: string;
  back: string;
  version: string;
  effectiveDate: string;
  notice: string;
  contact: string;
  sections: Array<{ heading: string; paragraph?: string; items?: string[] }>;
}> = {
  en: {
    title: 'Terms of Service',
    subtitle: 'Reference translation · Korean original controls',
    back: 'Back to home',
    version: 'Policy version',
    effectiveDate: 'Effective date',
    notice: 'English text is a reference translation. The Korean original is authoritative.',
    contact: 'For questions, contact info@kscc.kr.',
    sections: [
      {
        heading: 'Article 1 (Purpose)',
        paragraph: 'These Terms set out the conditions and procedures for using the KSCC Portal (the “Service”), operated by the Korea Sichuan-Chongqing Chamber of Commerce (the “Association”), and the rights, obligations, and responsibilities of users and the Association.',
      },
      {
        heading: 'Article 2 (Definitions)',
        items: [
          '“Service” means the website and related services provided by the Association.',
          '“User” means a member or non-member who uses the Service under these Terms.',
          '“Member” means a person who registers by providing personal information to the Service and may continuously receive Service information and use the Service.',
        ],
      },
      {
        heading: 'Article 3 (Effect and Changes to the Terms)',
        paragraph: 'These Terms apply to everyone who wishes to use the Service. The Association may change the Terms when necessary and will announce revised Terms through notices within the Service.',
      },
      {
        heading: 'Article 4 (Membership Registration)',
        paragraph: 'A User applies for membership by entering member information in the form specified by the Association and indicating agreement to these Terms. The Association permits use of the Service after reviewing eligibility.',
      },
      {
        heading: 'Article 5 (Member Obligations)',
        items: [
          'Members must comply with applicable laws and these Terms when using the Service.',
          'Members may not provide or share their account ID or password with a third party.',
          'Members must not enter false information or use another person’s information without authorization.',
          'Members must not use information obtained through the Service for commercial purposes or disclose it to a third party without the Association’s consent.',
        ],
      },
      {
        heading: 'Article 6 (Service Provision and Changes)',
        paragraph: 'The Association provides members with a directory, news and event information, a resource library, and inquiry services. The Association may change the Service and will announce the revised service details and availability date.',
      },
      {
        heading: 'Article 7 (Limitation of Liability)',
        paragraph: 'The Association is not responsible for failure to provide the Service caused by force majeure, including natural disasters, war, or interruption of services by a telecommunications carrier.',
      },
      {
        heading: 'Article 8 (Dispute Resolution)',
        paragraph: 'Disputes concerning these Terms are governed by the laws of the Republic of Korea. The Seoul Central District Court has jurisdiction over disputes.',
      },
    ],
  },
  zh: {
    title: '服务条款',
    subtitle: '参考译文 · 以韩文原文为准',
    back: '返回首页',
    version: '政策版本',
    effectiveDate: '生效日期',
    notice: '中文内容仅供参考，韩文原文为准。',
    contact: '如有疑问，请联系 info@kscc.kr。',
    sections: [
      {
        heading: '第1条（目的）',
        paragraph: '本条款旨在规定由韩国四川-重庆总商会（以下简称“本协会”）运营的 KSCC 门户（以下简称“服务”）的使用条件和程序，以及用户与本协会的权利、义务和责任。',
      },
      {
        heading: '第2条（定义）',
        items: [
          '“服务”是指本协会提供的网站及相关服务。',
          '“用户”是指根据本条款使用服务的会员和非会员。',
          '“会员”是指向服务提供个人信息并完成注册，可持续接收服务信息并继续使用服务的人。',
        ],
      },
      {
        heading: '第3条（条款的效力及变更）',
        paragraph: '本条款适用于所有希望使用服务的用户。本协会可在必要时修改条款，并通过服务内公告通知修改后的条款。',
      },
      {
        heading: '第4条（会员注册）',
        paragraph: '用户按照本协会规定的表格填写会员信息，并表示同意本条款，即可申请注册。本协会审核注册资格后允许使用服务。',
      },
      {
        heading: '第5条（会员义务）',
        items: [
          '会员使用服务时应遵守相关法律法规及本条款。',
          '会员不得向第三方提供或分享自己的账号和密码。',
          '会员不得填写虚假信息或盗用他人信息。',
          '未经本协会同意，会员不得将通过服务获取的信息用于营利目的或泄露给第三方。',
        ],
      },
      {
        heading: '第6条（服务提供及变更）',
        paragraph: '本协会向会员提供以下服务：会员目录、新闻和活动信息、资料库及咨询服务。本协会可以变更服务内容，并在公告中说明变更后的服务内容和提供日期。',
      },
      {
        heading: '第7条（责任限制）',
        paragraph: '因自然灾害、战争、电信运营商服务中断等不可抗力而无法提供服务时，本协会不承担提供服务方面的责任。',
      },
      {
        heading: '第8条（争议解决）',
        paragraph: '与本条款有关的争议适用大韩民国法律；发生争议时，由首尔中央地方法院管辖。',
      },
    ],
  },
};

export function TermsPolicyContent() {
  const { language } = useLanguage();

  if (language !== 'ko') {
    const copy = localizedTerms[language];
    return (
      <article className="max-w-none space-y-8 text-foreground" data-testid="terms-policy-document">
        <div>
          <p className="text-sm text-muted-foreground">
            {copy.version}: {CURRENT_TERMS_VERSION} · {copy.effectiveDate}: {POLICY_EFFECTIVE_DATE}
          </p>
          <p className="mt-2 text-sm text-muted-foreground" role="note" data-testid="terms-policy-translation-notice">
            {copy.notice}
          </p>
        </div>
        {copy.sections.map((section) => (
          <div key={section.heading}>
            <h2 className="mb-4 text-2xl font-bold">{section.heading}</h2>
            {section.paragraph && <p className="leading-relaxed text-muted-foreground">{section.paragraph}</p>}
            {section.items && (
              <ul className="list-disc space-y-2 pl-6 text-muted-foreground">
                {section.items.map((item) => <li key={item}>{item}</li>)}
              </ul>
            )}
          </div>
        ))}
        <div className="border-t border-border pt-8">
          <p className="text-sm text-muted-foreground">{copy.contact}</p>
        </div>
      </article>
    );
  }

  return (
    <article className="prose prose-lg dark:prose-invert max-w-none space-y-8 text-foreground dark:text-foreground">
      <div>
        <p className="text-muted-foreground dark:text-muted-foreground text-sm">
          정책 버전: {CURRENT_TERMS_VERSION} · 시행일: {POLICY_EFFECTIVE_DATE}
        </p>
      </div>

      <div>
        <h2 className="text-2xl font-bold mb-4">제1조 (목적)</h2>
        <p className="text-muted-foreground dark:text-muted-foreground leading-relaxed">
          이 약관은 한국 사천-충칭 총상회(이하 "본 협회")가 운영하는 KSCC 포털(이하 "서비스")의 이용 조건 및 절차, 이용자와 본 협회의 권리·의무 및 책임사항에 관한 사항을 규정함을 목적으로 합니다.
        </p>
      </div>

      <div>
        <h2 className="text-2xl font-bold mb-4">제2조 (정의)</h2>
        <ul className="list-disc pl-6 space-y-2 text-muted-foreground dark:text-muted-foreground">
          <li>"서비스"란 본 협회가 제공하는 웹사이트 및 관련 서비스를 의미합니다.</li>
          <li>"이용자"란 본 약관에 따라 서비스를 이용하는 회원 및 비회원을 의미합니다.</li>
          <li>"회원"이란 서비스에 개인정보를 제공하여 회원등록을 한 자로서, 서비스의 정보를 지속적으로 제공받으며 서비스를 계속적으로 이용할 수 있는 자를 의미합니다.</li>
        </ul>
      </div>

      <div>
        <h2 className="text-2xl font-bold mb-4">제3조 (약관의 효력 및 변경)</h2>
        <p className="text-muted-foreground dark:text-muted-foreground leading-relaxed">
          본 약관은 서비스를 이용하고자 하는 모든 이용자에게 적용됩니다. 본 협회는 필요한 경우 약관을 변경할 수 있으며, 변경된 약관은 서비스 내 공지사항을 통해 공지합니다.
        </p>
      </div>

      <div>
        <h2 className="text-2xl font-bold mb-4">제4조 (회원가입)</h2>
        <p className="text-muted-foreground dark:text-muted-foreground leading-relaxed">
          이용자는 본 협회가 정한 양식에 따라 회원정보를 기입한 후 이 약관에 동의한다는 의사표시를 함으로써 회원가입을 신청합니다. 본 협회는 가입 자격 검토 후 서비스 이용을 허락합니다.
        </p>
      </div>

      <div>
        <h2 className="text-2xl font-bold mb-4">제5조 (회원의 의무)</h2>
        <ul className="list-disc pl-6 space-y-2 text-muted-foreground dark:text-muted-foreground">
          <li>회원은 서비스 이용 시 관련 법령 및 본 약관의 규정을 준수하여야 합니다.</li>
          <li>회원은 자신의 아이디와 비밀번호를 제3자에게 제공하거나 공유할 수 없습니다.</li>
          <li>회원은 허위 정보를 기재하거나 타인의 정보를 도용하는 행위를 하여서는 안 됩니다.</li>
          <li>회원은 서비스를 통해 얻은 정보를 본 협회의 동의 없이 영리 목적으로 이용하거나 제3자에게 유출하여서는 안 됩니다.</li>
        </ul>
      </div>

      <div>
        <h2 className="text-2xl font-bold mb-4">제6조 (서비스 제공 및 변경)</h2>
        <p className="text-muted-foreground dark:text-muted-foreground leading-relaxed">
          본 협회는 회원에게 아래와 같은 서비스를 제공합니다: 회원 디렉토리, 뉴스 및 행사 정보, 자료실, 문의 서비스. 본 협회는 서비스의 내용을 변경할 수 있으며, 이 경우 변경된 서비스의 내용 및 제공일자를 명시하여 공지합니다.
        </p>
      </div>

      <div>
        <h2 className="text-2xl font-bold mb-4">제7조 (책임 제한)</h2>
        <p className="text-muted-foreground dark:text-muted-foreground leading-relaxed">
          본 협회는 천재지변, 전쟁, 기간통신사업자의 서비스 중단 등 불가항력으로 인하여 서비스를 제공할 수 없는 경우에는 서비스 제공에 관한 책임을 지지 않습니다.
        </p>
      </div>

      <div>
        <h2 className="text-2xl font-bold mb-4">제8조 (분쟁 해결)</h2>
        <p className="text-muted-foreground dark:text-muted-foreground leading-relaxed">
          본 약관에 관한 분쟁은 대한민국 법을 준거법으로 하며, 분쟁이 발생할 경우 서울중앙지방법원을 관할법원으로 합니다.
        </p>
      </div>

      <div className="border-t border-border dark:border-border pt-8">
        <p className="text-sm text-muted-foreground dark:text-muted-foreground">
          문의사항은 info@kscc.kr로 연락주시기 바랍니다.
        </p>
      </div>
    </article>
  );
}

export default function TermsPage() {
  const { language } = useLanguage();
  const pageCopy = language === 'ko'
    ? { title: '이용약관', subtitle: 'Terms of Service', back: '홈으로 돌아가기' }
    : localizedTerms[language];

  return (
    <div className="min-h-screen bg-background dark:bg-background">
       <section className="page-banner bg-muted dark:bg-muted">
        <div className="container">
          <div className="text-center">
            <h1 className="mb-2 text-2xl font-bold text-foreground dark:text-foreground sm:mb-4 sm:text-4xl">{pageCopy.title}</h1>
            <p className="text-sm text-muted-foreground dark:text-muted-foreground sm:text-lg">{pageCopy.subtitle}</p>
          </div>
        </div>
      </section>

      <section className="py-16">
        <div className="container max-w-4xl">
          <div className="mb-8">
            <Link href="/">
              <Button variant="outline" size="sm">
                <ArrowLeft className="h-4 w-4 mr-2" />
                {pageCopy.back}
              </Button>
            </Link>
          </div>

          <TermsPolicyContent />
        </div>
      </section>
    </div>
  );
}
