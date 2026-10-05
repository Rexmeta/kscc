import { useState } from 'react';
import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { t } from '@/lib/i18n';
import type { Language } from '@/lib/i18n';
import { useLanguage } from '@/contexts/LanguageContext';
import { localizePolicyEffectiveDate, selectPolicyContent } from '@shared/policyContent';
import { submitRegistration } from '@/lib/registerFlow';
import { apiRequest } from '@/lib/queryClient';
import { PrivacyPolicyContent } from '@/pages/Privacy';
import { TermsPolicyContent } from '@/pages/Terms';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  CURRENT_TERMS_VERSION,
  POLICY_EFFECTIVE_DATE,
} from '@shared/policies';
import { Eye, EyeOff, User, Mail, Lock, Building, Briefcase, Phone } from 'lucide-react';

const companySchema = z.object({
  name: z.string().min(2, '이름은 2자 이상이어야 합니다'),
  email: z.string().email('올바른 이메일을 입력해주세요'),
  password: z.string().min(8, '비밀번호는 8자 이상이어야 합니다').max(72, '비밀번호는 72자 이내여야 합니다'),
  confirmPassword: z.string(),
  companyName: z.string().optional(),
  business: z.string().optional(),
  contactEmail: z.string().email('올바른 이메일을 입력해주세요').optional().or(z.literal('')),
  contactPhone: z.string().optional(),
  termsAccepted: z.boolean().refine(val => val, '이용약관에 동의해주세요'),
  privacyAccepted: z.boolean().refine(val => val, '개인정보 처리방침에 동의해주세요'),
  codeOfConductRead: z.boolean().refine(val => val, '회원 행동강령 전문을 먼저 확인해주세요'),
  codeOfConductAccepted: z.boolean().refine(val => val, '회원 행동강령 전문 확인에 동의해주세요'),
  codeOfConductProcedureAccepted: z.boolean().refine(val => val, '행동강령 위반 처리 절차에 동의해주세요'),
}).refine((data) => data.password === data.confirmPassword, {
  message: "비밀번호가 일치하지 않습니다",
  path: ["confirmPassword"],
});

type RegisterForm = z.infer<typeof companySchema>;
type MemberCodeOfConduct = {
  version: number;
  title: string;
  content: string;
  contentEn?: string | null;
  contentZh?: string | null;
  publishedAt: string;
};
type PublishedPrivacyPolicy = {
  version: string;
  effectiveDate: string;
  title: string;
  content: string;
  contentEn?: string | null;
  contentZh?: string | null;
  publishedAt: string;
};

const legalDialogCopy: Record<Language, {
  termsTitle: string;
  privacyTitle: string;
  description: string;
  close: string;
  conductTitle: string;
  conductDescription: (version?: number) => string;
  conductRegionLabel: string;
  conductReferenceNotice: string;
  conductFallbackNotice: string;
  readConfirmed: string;
}> = {
  ko: {
    termsTitle: '이용약관',
    privacyTitle: '개인정보 처리방침',
    description: '가입에 필요한 정책 전문입니다. 내용을 확인한 뒤 닫기 버튼을 눌러주세요.',
    close: '닫기',
    conductTitle: '회원 행동강령 및 윤리규정',
    conductDescription: (version) => `게시 버전 ${version ?? ''}. 전문을 끝까지 확인한 뒤 확인 버튼을 누르세요.`,
    conductRegionLabel: '회원 행동강령 전문',
    conductReferenceNotice: '',
    conductFallbackNotice: '',
    readConfirmed: '전문을 확인했습니다',
  },
  en: {
    termsTitle: 'Terms of Service',
    privacyTitle: 'Privacy Policy',
    description: 'Review the full policies required for registration, then close this window.',
    close: 'Close',
    conductTitle: 'Member Code of Conduct and Ethics',
    conductDescription: (version) => `Published version ${version ?? ''}. Read to the end, then confirm.`,
    conductRegionLabel: 'Full member Code of Conduct',
    conductReferenceNotice: 'English text is a reference translation. The Korean original is authoritative.',
    conductFallbackNotice: 'An English translation is not available for this version. The Korean original is shown.',
    readConfirmed: 'I have read the full text',
  },
  zh: {
    termsTitle: '服务条款',
    privacyTitle: '隐私政策',
    description: '请查看注册所需的政策全文，然后关闭此窗口。',
    close: '关闭',
    conductTitle: '会员行为守则与伦理规定',
    conductDescription: (version) => `发布版本 ${version ?? ''}。请阅读至末尾后确认。`,
    conductRegionLabel: '会员行为守则全文',
    conductReferenceNotice: '中文内容仅供参考，韩文原文为准。',
    conductFallbackNotice: '此版本暂无中文译文，现显示韩文原文。',
    readConfirmed: '我已阅读全文',
  },
};

export default function RegisterPage() {
  const { language } = useLanguage();
  const legalCopy = legalDialogCopy[language];
  const [userType, setUserType] = useState<'staff' | 'company'>('staff');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [, setLocation] = useLocation();
  const { register: registerUser, startWechatLogin } = useAuth();
  const { toast } = useToast();
  const [isCodeOfConductOpen, setIsCodeOfConductOpen] = useState(false);
  const [openLegalPolicy, setOpenLegalPolicy] = useState<'terms' | 'privacy' | null>(null);
  const [hasReachedCodeOfConductEnd, setHasReachedCodeOfConductEnd] = useState(false);
  const codeOfConductContentRef = useRef<HTMLDivElement>(null);
  const codeOfConductQuery = useQuery<MemberCodeOfConduct>({
    queryKey: ['/api/policies/member-code-of-conduct'],
    queryFn: async () => {
      const response = await apiRequest('GET', '/api/policies/member-code-of-conduct');
      return response.json();
    },
    retry: false,
  });
  const privacyPolicyQuery = useQuery<PublishedPrivacyPolicy>({
    queryKey: ['/api/policies/privacy'],
    queryFn: async () => {
      const response = await apiRequest('GET', '/api/policies/privacy');
      return response.json();
    },
    retry: false,
  });
  const displayedConductPolicy = codeOfConductQuery.data
    ? selectPolicyContent(language, codeOfConductQuery.data)
    : null;

  const { register, handleSubmit, setError, setValue, watch, clearErrors, formState: { errors, isSubmitting } } = useForm<RegisterForm>({
    resolver: zodResolver(companySchema),
    defaultValues: {
      name: '',
      email: '',
      password: '',
      confirmPassword: '',
      companyName: '',
      business: '',
      contactEmail: '',
      contactPhone: '',
      termsAccepted: false,
      privacyAccepted: false,
      codeOfConductRead: false,
      codeOfConductAccepted: false,
      codeOfConductProcedureAccepted: false,
    },
  });
  const [confirmedPolicyVersion, setConfirmedPolicyVersion] = useState<number>();

  useEffect(() => {
    const version = codeOfConductQuery.data?.version;
    if (!version || confirmedPolicyVersion === version) return;
    setConfirmedPolicyVersion(version);
    setValue('codeOfConductRead', false);
    setValue('codeOfConductAccepted', false);
    setValue('codeOfConductProcedureAccepted', false);
    clearErrors([
      'codeOfConductRead',
      'codeOfConductAccepted',
      'codeOfConductProcedureAccepted',
    ]);
    setHasReachedCodeOfConductEnd(false);
  }, [codeOfConductQuery.data?.version, confirmedPolicyVersion, setValue, clearErrors]);

  useEffect(() => {
    if (!privacyPolicyQuery.data?.version) return;
    setValue('privacyAccepted', false);
    clearErrors('privacyAccepted');
  }, [privacyPolicyQuery.data?.version, setValue, clearErrors]);

  useEffect(() => {
    if (!isCodeOfConductOpen || !codeOfConductContentRef.current) return;
    const content = codeOfConductContentRef.current;
    setHasReachedCodeOfConductEnd(
      content.scrollHeight <= content.clientHeight + 4,
    );
  }, [isCodeOfConductOpen, codeOfConductQuery.data?.content]);

  const handleTabChange = (value: string) => {
    setUserType(value as 'staff' | 'company');
  };

  const onSubmit = async (data: RegisterForm) => {
    if (!privacyPolicyQuery.data) {
      toast({
        title: '회원가입 실패',
        description: '현재 개인정보처리방침을 불러올 수 없습니다. 다시 시도해주세요.',
        variant: 'destructive',
      });
      return;
    }
    await submitRegistration({
      data: {
        ...data,
        privacyPolicyVersion: privacyPolicyQuery.data.version,
        codeOfConductPolicyVersion: codeOfConductQuery.data?.version,
      },
      userType,
      registerUser: registerUser,
      toast,
      setLocation,
      setFieldError: (field, message) =>
        setError(field, { type: 'manual', message }),
    });
  };

  return (
    <div className="flex items-start justify-center bg-muted/30 px-4 pb-2 pt-4 dark:bg-muted/10 sm:pt-6">
      <div className="container">
        <div className="mx-auto max-w-md">
          <Card className="dark:bg-card dark:border-border">
             <CardHeader className="p-4 sm:p-6">
              <CardTitle className="text-center text-foreground dark:text-foreground">{t('auth.register.title')}</CardTitle>
            </CardHeader>
             <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
               <Tabs value={userType} onValueChange={handleTabChange} className="mb-4 sm:mb-6">
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger value="staff" data-testid="tab-staff">운영진</TabsTrigger>
                  <TabsTrigger value="company" data-testid="tab-company">회원사</TabsTrigger>
                </TabsList>
              </Tabs>

               <form onSubmit={handleSubmit(onSubmit)} className="space-y-3 sm:space-y-4">
                <div>
                  <Label htmlFor="name">{t('auth.register.name')}</Label>
                  <div className="relative">
                    <User className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="name"
                       autoComplete="name"
                      placeholder="홍길동"
                      className="pl-10"
                      {...register('name')}
                      data-testid="input-name"
                    />
                  </div>
                  {errors.name && (
                    <p className="text-sm text-destructive mt-1">{errors.name.message}</p>
                  )}
                </div>
                
                <div>
                  <Label htmlFor="email">{t('auth.register.email')}</Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="email"
                       autoComplete="email"
                      type="email"
                      placeholder="example@email.com"
                      className="pl-10"
                      {...register('email')}
                      data-testid="input-email"
                    />
                  </div>
                  {errors.email && (
                    <p className="text-sm text-destructive mt-1">{errors.email.message}</p>
                  )}
                </div>
                
                <div>
                  <Label htmlFor="password">{t('auth.register.password')}</Label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      placeholder="••••••••"
                      className="pl-10 pr-10"
                      {...register('password')}
                       autoComplete="new-password"
                      data-testid="input-password"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? '비밀번호 숨기기' : '비밀번호 표시'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      data-testid="button-toggle-password"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  {errors.password && (
                    <p className="text-sm text-destructive mt-1">{errors.password.message}</p>
                  )}
                </div>
                
                <div>
                  <Label htmlFor="confirmPassword">{t('auth.register.confirmPassword')}</Label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="confirmPassword"
                      type={showConfirmPassword ? "text" : "password"}
                      placeholder="••••••••"
                      className="pl-10 pr-10"
                      {...register('confirmPassword')}
                       autoComplete="new-password"
                      data-testid="input-confirm-password"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                      aria-label={showConfirmPassword ? '비밀번호 숨기기' : '비밀번호 표시'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      data-testid="button-toggle-confirm-password"
                    >
                      {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  {errors.confirmPassword && (
                    <p className="text-sm text-destructive mt-1">{errors.confirmPassword.message}</p>
                  )}
                </div>

                {userType === 'company' && (
                  <>
                    <div>
                      <Label htmlFor="companyName">회사명 *</Label>
                      <div className="relative">
                        <Building className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          id="companyName"
                          placeholder="주식회사 예시"
                          className="pl-10"
                          {...register('companyName')}
                          data-testid="input-company-name"
                        />
                      </div>
                      {errors.companyName && (
                        <p className="text-sm text-destructive mt-1">{errors.companyName.message}</p>
                      )}
                    </div>

                    <div>
                      <Label htmlFor="business">사업 내용 *</Label>
                      <div className="relative">
                        <Briefcase className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          id="business"
                          placeholder="무역, 제조업 등"
                          className="pl-10"
                          {...register('business')}
                          data-testid="input-business"
                        />
                      </div>
                      {errors.business && (
                        <p className="text-sm text-destructive mt-1">{errors.business.message}</p>
                      )}
                    </div>

                    <div>
                      <Label htmlFor="contactEmail">담당자 이메일 (선택)</Label>
                      <div className="relative">
                        <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          id="contactEmail"
                          type="email"
                          placeholder="contact@company.com"
                          className="pl-10"
                          {...register('contactEmail')}
                          data-testid="input-contact-email"
                        />
                      </div>
                      {errors.contactEmail && (
                        <p className="text-sm text-destructive mt-1">{errors.contactEmail.message}</p>
                      )}
                    </div>

                    <div>
                      <Label htmlFor="contactPhone">담당자 전화번호 (선택)</Label>
                      <div className="relative">
                        <Phone className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          id="contactPhone"
                          type="tel"
                          placeholder="010-1234-5678"
                          className="pl-10"
                          {...register('contactPhone')}
                          data-testid="input-contact-phone"
                        />
                      </div>
                    </div>
                  </>
                )}

                 <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-4">
                   <div className="flex items-start gap-2">
                     <Checkbox
                       id="termsAccepted"
                       checked={watch('termsAccepted')}
                       onCheckedChange={(checked) => setValue('termsAccepted', checked === true, { shouldValidate: true })}
                       aria-describedby={errors.termsAccepted ? 'error-terms' : undefined}
                       data-testid="checkbox-terms"
                     />
                     <Label htmlFor="termsAccepted" className="text-sm font-normal leading-relaxed">
                        <button
                          type="button"
                          className="text-primary hover:underline"
                          aria-haspopup="dialog"
                          onClick={() => setOpenLegalPolicy('terms')}
                          data-testid="button-open-terms-policy"
                        >
                           {legalCopy.termsTitle}
                         </button>{language === 'ko' ? '에 동의합니다. (필수)' : language === 'en' ? ': I agree. (Required)' : '：同意（必选）'}
                     </Label>
                   </div>
                   {errors.termsAccepted && (
                     <p id="error-terms" role="alert" className="text-sm text-destructive">{errors.termsAccepted.message}</p>
                   )}
                   <div className="flex items-start gap-2">
                     <Checkbox
                       id="privacyAccepted"
                       checked={watch('privacyAccepted')}
                       onCheckedChange={(checked) => setValue('privacyAccepted', checked === true, { shouldValidate: true })}
                       aria-describedby={errors.privacyAccepted ? 'error-registration-privacy' : undefined}
                       data-testid="checkbox-registration-privacy"
                     />
                     <Label htmlFor="privacyAccepted" className="text-sm font-normal leading-relaxed">
                        <button
                          type="button"
                          className="text-primary hover:underline"
                          aria-haspopup="dialog"
                          onClick={() => setOpenLegalPolicy('privacy')}
                          data-testid="button-open-privacy-policy"
                        >
                           {legalCopy.privacyTitle}
                         </button>{language === 'ko' ? '에 동의합니다. (필수)' : language === 'en' ? ': I agree. (Required)' : '：同意（必选）'}
                     </Label>
                   </div>
                   {errors.privacyAccepted && (
                     <p id="error-registration-privacy" role="alert" className="text-sm text-destructive">{errors.privacyAccepted.message}</p>
                   )}
                    <p className="ml-6 text-xs text-muted-foreground">
                      {privacyPolicyQuery.data
                       ? language === 'ko'
                         ? `정책 버전 ${privacyPolicyQuery.data.version} · 시행일 ${privacyPolicyQuery.data.effectiveDate}`
                         : language === 'en'
                           ? `Policy version ${privacyPolicyQuery.data.version} · Effective date ${localizePolicyEffectiveDate(language, privacyPolicyQuery.data.effectiveDate)}`
                           : `政策版本 ${privacyPolicyQuery.data.version} · 生效日期 ${localizePolicyEffectiveDate(language, privacyPolicyQuery.data.effectiveDate)}`
                       : language === 'ko'
                         ? '개인정보처리방침을 확인하는 중...'
                         : language === 'en'
                           ? 'Loading the privacy policy...'
                           : '正在加载隐私政策...'}
                    </p>
                    {privacyPolicyQuery.isError && (
                      <div role="alert" className="ml-6 flex items-center justify-between gap-2 text-sm text-destructive">
                          <span>{language === 'ko'
                            ? '개인정보처리방침을 불러오지 못해 가입할 수 없습니다.'
                            : language === 'en'
                              ? 'Registration is unavailable because the privacy policy could not be loaded.'
                              : '无法加载隐私政策，因此不能注册。'}</span>
                        <Button type="button" size="sm" variant="outline" onClick={() => privacyPolicyQuery.refetch()}>
                          {language === 'ko' ? '다시 시도' : language === 'en' ? 'Retry' : '重试'}
                        </Button>
                      </div>
                    )}
                    <div className="space-y-2 border-t border-border pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-medium">{legalCopy.conductTitle} ({language === 'ko' ? '필수' : language === 'en' ? 'Required' : '必选'})</p>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setIsCodeOfConductOpen(true)}
                          disabled={!codeOfConductQuery.data}
                          data-testid="button-read-code-of-conduct"
                        >
                          {codeOfConductQuery.isLoading
                            ? language === 'ko' ? '전문 불러오는 중...' : language === 'en' ? 'Loading policy...' : '正在加载政策全文...'
                            : codeOfConductQuery.data
                              ? language === 'ko'
                                ? `전문 확인 · 버전 ${codeOfConductQuery.data.version}`
                                : language === 'en'
                                  ? `Read full text · Version ${codeOfConductQuery.data.version}`
                                  : `查看全文 · 版本 ${codeOfConductQuery.data.version}`
                              : language === 'ko'
                                ? '전문을 불러올 수 없습니다'
                                : language === 'en'
                                  ? 'Policy could not be loaded'
                                  : '无法加载政策全文'}
                        </Button>
                      </div>
                      {codeOfConductQuery.isError && (
                        <div role="alert" className="flex items-center justify-between gap-2 text-sm text-destructive">
                          <span>{language === 'ko'
                            ? '행동강령을 불러오지 못해 가입할 수 없습니다.'
                            : language === 'en'
                              ? 'Registration is unavailable because the Code of Conduct could not be loaded.'
                              : '无法加载行为守则，因此不能注册。'}</span>
                          <Button type="button" size="sm" variant="outline" onClick={() => codeOfConductQuery.refetch()}>
                          {language === 'ko' ? '다시 시도' : language === 'en' ? 'Retry' : '重试'}
                          </Button>
                        </div>
                      )}
                      <div className="flex items-start gap-2">
                        <Checkbox
                          id="codeOfConductAccepted"
                          disabled={!watch('codeOfConductRead') || !codeOfConductQuery.data}
                          checked={watch('codeOfConductAccepted')}
                          onCheckedChange={(checked) => setValue('codeOfConductAccepted', checked === true, { shouldValidate: true })}
                          aria-describedby={errors.codeOfConductAccepted ? 'error-registration-code-of-conduct' : undefined}
                          data-testid="checkbox-code-of-conduct"
                        />
                        <Label htmlFor="codeOfConductAccepted" className="text-sm font-normal leading-relaxed">
                          {language === 'ko'
                            ? '행동강령 전문을 확인하고 준수하는 데 동의합니다. (필수)'
                            : language === 'en'
                              ? 'I have read and agree to follow the Code of Conduct. (Required)'
                              : '我已阅读并同意遵守行为守则。（必选）'}
                        </Label>
                      </div>
                      {errors.codeOfConductAccepted && (
                        <p id="error-registration-code-of-conduct" role="alert" className="text-sm text-destructive">{errors.codeOfConductAccepted.message}</p>
                      )}
                      <div className="flex items-start gap-2">
                        <Checkbox
                          id="codeOfConductProcedureAccepted"
                          checked={watch('codeOfConductProcedureAccepted')}
                          disabled={!codeOfConductQuery.data}
                          onCheckedChange={(checked) => setValue('codeOfConductProcedureAccepted', checked === true, { shouldValidate: true })}
                          aria-describedby={errors.codeOfConductProcedureAccepted ? 'error-registration-code-of-conduct-procedure' : undefined}
                          data-testid="checkbox-code-of-conduct-procedure"
                        />
                        <Label htmlFor="codeOfConductProcedureAccepted" className="text-sm font-normal leading-relaxed">
                          {language === 'ko'
                            ? '행동강령 위반 시 신고·조사·소명·심의·결정 및 이의신청 절차에 동의합니다. (필수)'
                            : language === 'en'
                              ? 'I agree to the reporting, investigation, response, review, decision, and appeal procedure for Code of Conduct violations. (Required)'
                              : '我同意行为守则违规事项的举报、调查、陈述、审议、决定及申诉程序。（必选）'}
                        </Label>
                      </div>
                      {errors.codeOfConductProcedureAccepted && (
                        <p id="error-registration-code-of-conduct-procedure" role="alert" className="text-sm text-destructive">{errors.codeOfConductProcedureAccepted.message}</p>
                      )}
                      {!watch('codeOfConductRead') && codeOfConductQuery.data && (
                        <p className="text-xs text-muted-foreground">전문 확인 버튼을 눌러 내용을 끝까지 읽은 뒤 동의할 수 있습니다.</p>
                      )}
                    </div>
                   <p className="text-xs text-muted-foreground">
                         {language === 'ko'
                           ? `이용약관 버전 ${CURRENT_TERMS_VERSION} / 시행일 ${POLICY_EFFECTIVE_DATE}`
                           : language === 'en'
                             ? `Terms version ${CURRENT_TERMS_VERSION} / Effective date ${POLICY_EFFECTIVE_DATE}`
                             : `服务条款版本 ${CURRENT_TERMS_VERSION} / 生效日期 ${POLICY_EFFECTIVE_DATE}`}
                   </p>
                 </div>
                
                <Button 
                  type="submit" 
                  className="w-full" 
                  disabled={isSubmitting || !privacyPolicyQuery.data || !codeOfConductQuery.data}
                  data-testid="button-register"
                >
                  {isSubmitting ? '가입 중...' : t('auth.register.submit')}
                </Button>
              </form>

                <Dialog
                  open={openLegalPolicy !== null}
                  onOpenChange={(open) => {
                    if (!open) setOpenLegalPolicy(null);
                  }}
                >
                  <DialogContent className="max-h-[90vh] max-w-3xl">
                    <DialogHeader>
                      <DialogTitle>
                         {openLegalPolicy === 'terms' ? legalCopy.termsTitle : legalCopy.privacyTitle}
                      </DialogTitle>
                      <DialogDescription>
                         {legalCopy.description}
                      </DialogDescription>
                    </DialogHeader>
                    <div
                      className="max-h-[65vh] overflow-y-auto overflow-x-hidden px-1"
                      data-testid={`content-registration-${openLegalPolicy ?? 'policy'}`}
                    >
                      {openLegalPolicy === 'terms' ? (
                        <TermsPolicyContent />
                      ) : openLegalPolicy === 'privacy' ? (
                        <PrivacyPolicyContent />
                      ) : null}
                    </div>
                    <DialogFooter>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setOpenLegalPolicy(null)}
                        data-testid="button-close-legal-policy"
                      >
                         {legalCopy.close}
                      </Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>

                <Dialog open={isCodeOfConductOpen} onOpenChange={setIsCodeOfConductOpen}>
                  <DialogContent className="max-h-[90vh] max-w-3xl">
                    <DialogHeader>
                      <DialogTitle>{legalCopy.conductTitle}</DialogTitle>
                      <DialogDescription>
                        {legalCopy.conductDescription(codeOfConductQuery.data?.version)}
                      </DialogDescription>
                    </DialogHeader>
                    <div
                      ref={codeOfConductContentRef}
                      role="region"
                      aria-label={legalCopy.conductRegionLabel}
                      tabIndex={0}
                      onScroll={(event) => {
                        const element = event.currentTarget;
                        if (element.scrollTop + element.clientHeight >= element.scrollHeight - 8) {
                          setHasReachedCodeOfConductEnd(true);
                        }
                      }}
                      className="max-h-[60vh] overflow-y-auto rounded-md border bg-muted/20 p-4 text-sm leading-7 whitespace-pre-wrap"
                      data-testid="content-code-of-conduct"
                    >
                      {displayedConductPolicy?.isReferenceTranslation && (
                        <p className="mb-3 text-xs text-muted-foreground" role="note">
                          {legalCopy.conductReferenceNotice}
                        </p>
                      )}
                      {displayedConductPolicy?.isKoreanFallback && (
                        <p className="mb-3 text-xs text-muted-foreground" role="note">
                          {legalCopy.conductFallbackNotice}
                        </p>
                      )}
                      {displayedConductPolicy?.content}
                    </div>
                    <DialogFooter>
                      <Button type="button" variant="outline" onClick={() => setIsCodeOfConductOpen(false)}>
                        {legalCopy.close}
                      </Button>
                      <Button
                        type="button"
                        disabled={!hasReachedCodeOfConductEnd || !codeOfConductQuery.data}
                        onClick={() => {
                          setValue('codeOfConductRead', true, { shouldValidate: true });
                          setIsCodeOfConductOpen(false);
                        }}
                        data-testid="button-confirm-code-of-conduct-read"
                      >
                          {legalCopy.readConfirmed}
                      </Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>

               <div className="relative my-5">
                 <div className="absolute inset-0 flex items-center">
                   <span className="w-full border-t" />
                 </div>
                 <div className="relative flex justify-center text-xs uppercase">
                   <span className="bg-card px-2 text-muted-foreground">또는</span>
                 </div>
               </div>
               <Button
                 type="button"
                 variant="outline"
                 className="w-full"
                 onClick={startWechatLogin}
                 data-testid="button-wechat-login"
               >
                 {t('auth.wechat.register')}
               </Button>
              
               <div className="mt-4 text-center sm:mt-6">
                <p className="text-sm text-muted-foreground dark:text-muted-foreground">
                  이미 계정이 있으신가요?{' '}
                  <Link href="/login" className="text-primary hover:underline">
                    {t('auth.register.login')}
                  </Link>
                </p>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
