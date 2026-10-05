import { useState, type MouseEvent } from 'react';
import { Link, useLocation } from 'wouter';
import { t, type Language } from '@/lib/i18n';
import { useLanguage } from '@/contexts/LanguageContext';
import { Building2, Phone, Mail, MessageSquare, Youtube, Linkedin } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import LoginRequiredDialog from './LoginRequiredDialog';

const SNS_LINKS = {
  kakao: import.meta.env.VITE_SNS_KAKAO || '',
  wechat: import.meta.env.VITE_SNS_WECHAT || '',
  linkedin: import.meta.env.VITE_SNS_LINKEDIN || '',
  youtube: import.meta.env.VITE_SNS_YOUTUBE || '',
};

const footerCopy: Record<Language, {
  organization: string;
  tagline: string;
  quickLinks: string;
  memberServices: string;
  membershipGuide: string;
  customerSupport: string;
  contact: string;
  address: string;
  kakao: string;
  wechat: string;
  copyright: string;
  privacyPolicy: string;
  terms: string;
}> = {
  ko: {
    organization: '한국 사천-충칭 총상회',
    tagline: '한·중 경제문화 교류의 중심',
    quickLinks: '빠른 링크',
    memberServices: '회원 서비스',
    membershipGuide: '멤버십 안내',
    customerSupport: '고객 지원',
    contact: '연락처',
    address: '경기 화성시 동탄구 동탄중심상가2길 26-15, 601호',
    kakao: '카카오톡',
    wechat: '위챗',
    copyright: '© 2024 한국 사천-충칭 총상회. 모든 권리 보유.',
    privacyPolicy: '개인정보처리방침',
    terms: '이용약관',
  },
  en: {
    organization: 'Korea Sichuan-Chongqing Chamber of Commerce',
    tagline: 'A hub for economic and cultural exchange between Korea and China',
    quickLinks: 'Quick Links',
    memberServices: 'Member Services',
    membershipGuide: 'Membership Guide',
    customerSupport: 'Customer Support',
    contact: 'Contact',
    address: 'Room 601, 26-15 Dongtan-jungsimsangga 2-gil, Dongtan-gu, Hwaseong-si, Gyeonggi-do, South Korea',
    kakao: 'KakaoTalk',
    wechat: 'WeChat',
    copyright: '© 2024 Korea Sichuan-Chongqing Chamber of Commerce. All rights reserved.',
    privacyPolicy: 'Privacy Policy',
    terms: 'Terms of Service',
  },
  zh: {
    organization: '韩国四川-重庆总商会',
    tagline: '韩中经济文化交流中心',
    quickLinks: '快速链接',
    memberServices: '会员服务',
    membershipGuide: '会员指南',
    customerSupport: '客户支持',
    contact: '联系方式',
    address: '韩国京畿道华城市东滩区东滩中心商街2街26-15号601室',
    kakao: 'KakaoTalk',
    wechat: '微信',
    copyright: '© 2024 韩国四川-重庆总商会。保留所有权利。',
    privacyPolicy: '隐私政策',
    terms: '服务条款',
  },
};

export default function Footer() {
  const { language } = useLanguage();
  const copy = footerCopy[language];
  const [, setLocation] = useLocation();
  const { isAuthenticated } = useAuth();
  const [loginRequiredOpen, setLoginRequiredOpen] = useState(false);

  const handleProtectedNavigation = (event: MouseEvent) => {
    if (!isAuthenticated) {
      event.preventDefault();
      setLoginRequiredOpen(true);
    }
  };

  const goToLogin = () => {
    setLoginRequiredOpen(false);
    setLocation('/login');
  };

  return (
    <>
      <footer className="bg-foreground text-white py-12">
        <div className="container">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-8 mb-8">
          {/* Brand */}
          <div>
            <div className="flex items-center gap-3 mb-4">
              <div className="flex h-14 w-14 items-center justify-center rounded-lg bg-gradient-to-br from-primary to-accent flex-shrink-0">
                <span className="text-lg font-bold text-white leading-none">KSCC</span>
              </div>
              <div>
                <div className="font-bold">{copy.organization}</div>
              </div>
            </div>
            <p className="text-sm opacity-75 leading-relaxed">{copy.tagline}</p>
          </div>

          {/* Quick Links */}
          <div>
            <h4 className="font-bold mb-4">{copy.quickLinks}</h4>
            <nav className="space-y-2 text-sm">
              <Link href="/about" className="block opacity-75 hover:opacity-100 transition-opacity">
                {t('nav.about')}
              </Link>
              <Link href="/news" className="block opacity-75 hover:opacity-100 transition-opacity">
                {t('nav.news')}
              </Link>
              <Link href="/events" className="block opacity-75 hover:opacity-100 transition-opacity">
                {t('nav.events')}
              </Link>
              <Link
                href="/members"
                onClick={handleProtectedNavigation}
                className="block opacity-75 hover:opacity-100 transition-opacity"
              >
                {t('nav.members')}
              </Link>
              <Link
                href="/resources"
                onClick={handleProtectedNavigation}
                className="block opacity-75 hover:opacity-100 transition-opacity"
              >
                {t('nav.resources')}
              </Link>
            </nav>
          </div>

          {/* Member Services */}
          <div>
            <h4 className="font-bold mb-4">{copy.memberServices}</h4>
            <nav className="space-y-2 text-sm">
              <Link href="/login" className="block opacity-75 hover:opacity-100 transition-opacity">
                {t('nav.login')}
              </Link>
              <Link href="/register" className="block opacity-75 hover:opacity-100 transition-opacity">
                {t('nav.register')}
              </Link>
              <Link href="/dashboard" className="block opacity-75 hover:opacity-100 transition-opacity">
                {copy.membershipGuide}
              </Link>
              <Link href="/contact" className="block opacity-75 hover:opacity-100 transition-opacity">
                {copy.customerSupport}
              </Link>
            </nav>
          </div>

          {/* Contact */}
          <div>
            <h4 className="font-bold mb-4">{copy.contact}</h4>
            <div className="space-y-2 text-sm opacity-75">
              <div className="flex items-start gap-2">
                <Building2 className="h-4 w-4 mt-0.5 flex-shrink-0" />
                <span>{copy.address}</span>
              </div>
              <div className="flex items-center gap-2">
                <Phone className="h-4 w-4 flex-shrink-0" />
                <span>+82-2-1234-5678</span>
              </div>
              <div className="flex items-center gap-2">
                <Mail className="h-4 w-4 flex-shrink-0" />
                <span>info@kscc.kr</span>
              </div>
            </div>

            {/* Social Links — only shown when URL is configured */}
            {(SNS_LINKS.kakao || SNS_LINKS.wechat || SNS_LINKS.linkedin || SNS_LINKS.youtube) && (
              <div className="flex gap-3 mt-4">
                {SNS_LINKS.kakao && (
                  <a
                    href={SNS_LINKS.kakao}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={copy.kakao}
                    className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 transition-colors"
                  >
                    <MessageSquare className="h-5 w-5" />
                  </a>
                )}
                {SNS_LINKS.wechat && (
                  <a
                    href={SNS_LINKS.wechat}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={copy.wechat}
                    className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 transition-colors"
                  >
                    <MessageSquare className="h-5 w-5" />
                  </a>
                )}
                {SNS_LINKS.linkedin && (
                  <a
                    href={SNS_LINKS.linkedin}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="LinkedIn"
                    className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 transition-colors"
                  >
                    <Linkedin className="h-5 w-5" />
                  </a>
                )}
                {SNS_LINKS.youtube && (
                  <a
                    href={SNS_LINKS.youtube}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="YouTube"
                    className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 transition-colors"
                  >
                    <Youtube className="h-5 w-5" />
                  </a>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Bottom Bar */}
        <div className="border-t border-white/10 pt-6">
          <div className="flex flex-col md:flex-row justify-between items-center gap-4 text-sm opacity-75">
            <div>
              {copy.copyright}
            </div>
            <div className="flex gap-6">
              <Link href="/privacy" className="hover:opacity-100 transition-opacity">
                {copy.privacyPolicy}
              </Link>
              <Link href="/terms" className="hover:opacity-100 transition-opacity">
                {copy.terms}
              </Link>
            </div>
          </div>
        </div>
        </div>
      </footer>
      <LoginRequiredDialog
        open={loginRequiredOpen}
        onOpenChange={setLoginRequiredOpen}
        onLogin={goToLogin}
      />
    </>
  );
}
