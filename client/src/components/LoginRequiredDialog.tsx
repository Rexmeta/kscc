import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { Language } from '@/lib/i18n';
import { useLanguage } from '@/contexts/LanguageContext';

type LoginRequiredDialogVariant = 'menu' | 'survey';

interface LoginRequiredDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLogin: () => void;
  title?: string;
  description?: string;
  variant?: LoginRequiredDialogVariant;
}

const loginRequiredCopy: Record<Language, {
  close: string;
  login: string;
  menu: { title: string; description: string };
  survey: { title: string; description: string };
}> = {
  ko: {
    close: '닫기',
    login: '로그인 화면으로 이동',
    menu: {
      title: '로그인이 필요한 메뉴입니다',
      description: '회원사와 자료센터는 로그인한 사용자만 이용할 수 있습니다.',
    },
    survey: {
      title: '로그인이 필요한 서비스입니다',
      description: '설문 참여는 로그인 후에 사용할 수 있습니다.',
    },
  },
  en: {
    close: 'Close',
    login: 'Go to login',
    menu: {
      title: 'Login required to access this menu',
      description: 'Member organizations and the Resource Center are available only to signed-in users.',
    },
    survey: {
      title: 'Sign-in required',
      description: 'Sign in to participate in surveys.',
    },
  },
  zh: {
    close: '关闭',
    login: '前往登录页面',
    menu: {
      title: '此菜单需要登录后使用',
      description: '登录用户方可使用会员企业目录和资料中心。',
    },
    survey: {
      title: '此服务需要登录',
      description: '登录后即可参与问卷调查。',
    },
  },
};

export default function LoginRequiredDialog({
  open,
  onOpenChange,
  onLogin,
  title,
  description,
  variant = 'menu',
}: LoginRequiredDialogProps) {
  const { language } = useLanguage();
  const copy = loginRequiredCopy[language];
  const content = copy[variant];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{title ?? content.title}</DialogTitle>
          <DialogDescription>{description ?? content.description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {copy.close}
          </Button>
          <Button onClick={onLogin}>{copy.login}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}