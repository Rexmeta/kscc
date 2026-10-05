import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Globe } from 'lucide-react';
import type { Language } from '@/lib/i18n';
import { useLanguage } from '@/contexts/LanguageContext';

const languages: { code: Language; name: string; flag: string; shortLabel: string }[] = [
  { code: 'ko', name: '한국어', flag: '🇰🇷', shortLabel: 'KO' },
  { code: 'en', name: 'English', flag: '🇺🇸', shortLabel: 'EN' },
  { code: 'zh', name: '中文', flag: '🇨🇳', shortLabel: '中文' },
];

const languageButtonLabels: Record<Language, (name: string) => string> = {
  ko: (name) => `언어 선택 · 현재 ${name}`,
  en: (name) => `Select language · Current: ${name}`,
  zh: (name) => `选择语言 · 当前：${name}`,
};

interface LanguageSwitcherProps {
  compact?: boolean;
}

export default function LanguageSwitcher({ compact = false }: LanguageSwitcherProps) {
  const { language, setLanguage } = useLanguage();

  const current = languages.find(lang => lang.code === language) || languages[0];
  const buttonLabel = languageButtonLabels[language](current.name);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="gap-2"
          aria-label={buttonLabel}
          title={buttonLabel}
        >
          <Globe className="h-4 w-4" />
          <span
            className={`text-xs font-semibold ${compact ? '2xl:hidden' : 'sm:hidden'}`}
            aria-hidden="true"
          >
            {current.shortLabel}
          </span>
          <span className={compact ? 'hidden 2xl:inline' : 'hidden sm:inline'}>{current.flag}</span>
          <span className={compact ? 'hidden 2xl:inline' : 'hidden sm:inline'}>{current.name}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {languages.map((lang) => (
          <DropdownMenuItem
            key={lang.code}
            onSelect={() => setLanguage(lang.code)}
            className={`gap-2 ${language === lang.code ? 'bg-muted' : ''}`}
          >
            <span>{lang.flag}</span>
            <span>{lang.name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
