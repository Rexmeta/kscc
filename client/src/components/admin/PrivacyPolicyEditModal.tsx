import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History, Loader2, Eye, Pencil, Save } from 'lucide-react';
import type { PostWithTranslations } from '@shared/schema';
import { parsePrivacyPolicyMetadata, updatePrivacyPolicyMetadata } from '@shared/privacyPolicy';
import { apiRequest, fetchJson } from '@/lib/queryClient';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

type PublishedPolicy = {
  version: string;
  effectiveDate: string;
  title: string;
  content: string;
  contentEn: string | null;
  contentZh: string | null;
  publishedAt: string;
};

type PolicyVersionSummary = {
  sequence: number;
  version: string;
  effectiveDate: string;
  title: string;
  publishedAt: string;
  publishedByName: string | null;
};

type PolicyVersionDetail = PolicyVersionSummary & {
  content: string;
  contentEn: string | null;
  contentZh: string | null;
};

const currentPolicyPath = '/api/policies/privacy';
const versionsPath = '/api/admin/policies/privacy/versions';
const versionPath = (version: string) => `${versionsPath}/${encodeURIComponent(version)}`;

export function PrivacyPolicyEditModal({
  isOpen,
  onClose,
  page,
}: {
  isOpen: boolean;
  onClose: () => void;
  page: PostWithTranslations;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [version, setVersion] = useState('');
  const [effectiveDate, setEffectiveDate] = useState('');
  const [content, setContent] = useState('');
  const [contentEn, setContentEn] = useState('');
  const [contentZh, setContentZh] = useState('');
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null);
  const pageContent = page.translations.find((item) => item.locale === 'ko')?.content || '';

  const currentPolicyQuery = useQuery<PublishedPolicy>({
    queryKey: [currentPolicyPath],
    queryFn: ({ signal }) => fetchJson(currentPolicyPath, { signal }),
    enabled: isOpen,
    retry: false,
  });
  const versionsQuery = useQuery<{ versions: PolicyVersionSummary[] }>({
    queryKey: [versionsPath],
    queryFn: async () => {
      const response = await apiRequest('GET', versionsPath);
      return response.json();
    },
    enabled: isOpen,
  });
  const selectedVersionQuery = useQuery<PolicyVersionDetail>({
    queryKey: [versionPath(selectedVersion || '')],
    queryFn: async () => {
      const response = await apiRequest('GET', versionPath(selectedVersion!));
      return response.json();
    },
    enabled: selectedVersion !== null,
  });

  useEffect(() => {
    if (!isOpen) {
      setIsPreviewOpen(false);
      return;
    }
    const current = currentPolicyQuery.data;
    if (current) {
      setVersion(current.version);
      setEffectiveDate(current.effectiveDate);
      setContent(current.content);
      setContentEn(current.contentEn || '');
      setContentZh(current.contentZh || '');
      return;
    }
    const metadata = parsePrivacyPolicyMetadata(pageContent);
    setContent(pageContent);
    setContentEn('');
    setContentZh('');
    setVersion(metadata?.version || '');
    setEffectiveDate(metadata?.effectiveDate || '');
  }, [isOpen, currentPolicyQuery.data, pageContent]);

  const contentMetadata = useMemo(() => parsePrivacyPolicyMetadata(content), [content]);
  const metadataMatches = contentMetadata?.version === version.trim() &&
    contentMetadata?.effectiveDate === effectiveDate.trim();

  const publishMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest('POST', '/api/admin/policies/privacy/publish', {
        version: version.trim(),
        effectiveDate: effectiveDate.trim(),
        content,
        contentEn,
        contentZh,
      });
      return response.json() as Promise<{ version: string; effectiveDate: string; publishedAt: string }>;
    },
    onSuccess: (published) => {
      queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
      queryClient.invalidateQueries({ queryKey: [currentPolicyPath] });
      queryClient.invalidateQueries({ queryKey: [versionsPath] });
      toast({
        title: '개인정보처리방침 게시 완료',
        description: `버전 ${published.version} · 시행일 ${published.effectiveDate}이 적용되었습니다.`,
      });
      onClose();
    },
    onError: async (error) => {
      const message = error instanceof Error ? error.message : '게시 권한과 입력 내용을 확인해주세요.';
      toast({
        title: '개인정보처리방침 게시 실패',
        description: message,
        variant: 'destructive',
      });
    },
  });

  const handleContentChange = (nextContent: string) => {
    setContent(nextContent);
    const metadata = parsePrivacyPolicyMetadata(nextContent);
    if (metadata) {
      if (metadata.version !== currentPolicyQuery.data?.version) {
        setContentEn('');
        setContentZh('');
      }
      setVersion(metadata.version);
      setEffectiveDate(metadata.effectiveDate);
    }
  };

  const updateMetadata = (field: 'version' | 'effectiveDate', value: string) => {
    const next = {
      version: field === 'version' ? value : version,
      effectiveDate: field === 'effectiveDate' ? value : effectiveDate,
    };
    if (field === 'version') setVersion(value);
    else setEffectiveDate(value);
    if (field === 'version' && value.trim() !== currentPolicyQuery.data?.version) {
      setContentEn('');
      setContentZh('');
    }
    setContent((current) => updatePrivacyPolicyMetadata(current, next));
  };

  const formatDate = (value: string) =>
    new Date(value).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <>
      <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>개인정보처리방침 편집</DialogTitle>
            <DialogDescription>
              한국어 원문이 기준 문서입니다. 영어·중국어 참고 번역을 함께 게시할 수 있으며, 번역이 비어 있으면 해당 언어 화면에는 한국어 원문이 표시됩니다. 대괄호 플레이스홀더는 실제 정보 확인 전까지 보존하세요.
            </DialogDescription>
          </DialogHeader>

          {currentPolicyQuery.isError && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 p-3 text-sm text-destructive">
              <span>현재 게시본을 불러오지 못했습니다. 편집 전에 최신 문안을 확인해주세요.</span>
              <Button type="button" size="sm" variant="outline" onClick={() => currentPolicyQuery.refetch()}>
                다시 시도
              </Button>
            </div>
          )}

          {isPreviewOpen ? (
            <div className="space-y-4" data-testid="privacy-policy-preview">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 dark:border-blue-800 dark:bg-blue-950/30">
                <div className="text-sm text-blue-900 dark:text-blue-200">
                  공개 화면 미리보기
                  <p className="text-xs text-blue-700 dark:text-blue-300">
                    게시하지 않고 현재 입력한 문안만 표시합니다.
                  </p>
                </div>
                <Button type="button" variant="ghost" size="sm" onClick={() => setIsPreviewOpen(false)}>
                  <Pencil className="mr-2 h-4 w-4" />
                  편집으로 돌아가기
                </Button>
              </div>
              <div className="rounded-lg border bg-background p-4">
                <div className="mb-4 flex flex-wrap gap-x-6 gap-y-1 text-sm font-medium">
                  <span>정책 버전: {version || '미입력'}</span>
                  <span>시행일: {effectiveDate || '미입력'}</span>
                </div>
                <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words font-sans text-sm leading-7">
                  {content}
                </pre>
                <div className="mt-5 grid gap-4 border-t pt-4 md:grid-cols-2">
                  <div>
                    <h3 className="mb-2 text-sm font-semibold">English reference preview</h3>
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-sans text-xs leading-6">
                      {contentEn.trim() || 'No translation; the Korean original will be shown.'}
                    </pre>
                  </div>
                  <div>
                    <h3 className="mb-2 text-sm font-semibold">中文参考译文预览</h3>
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-sans text-xs leading-6">
                      {contentZh.trim() || '暂无译文；将显示韩文原文。'}
                    </pre>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="privacy-policy-version">정책 버전</Label>
                  <Input
                    id="privacy-policy-version"
                    value={version}
                    onChange={(event) => updateMetadata('version', event.target.value)}
                    maxLength={100}
                    data-testid="input-privacy-policy-version"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="privacy-policy-effective-date">시행일</Label>
                  <Input
                    id="privacy-policy-effective-date"
                    value={effectiveDate}
                    onChange={(event) => updateMetadata('effectiveDate', event.target.value)}
                    maxLength={200}
                    placeholder="[2026년 ○월 ○일]"
                    data-testid="input-privacy-policy-effective-date"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="privacy-policy-content">한국어 원문</Label>
                <Textarea
                  id="privacy-policy-content"
                  value={content}
                  onChange={(event) => handleContentChange(event.target.value)}
                  rows={24}
                  className="min-h-[50vh] whitespace-pre-wrap font-mono text-sm"
                  data-testid="textarea-privacy-policy"
                />
                {!metadataMatches && (
                  <p role="alert" className="text-sm text-destructive">
                    원문 안의 ‘시행일:’과 ‘버전:’ 줄이 위 입력값과 일치하도록 확인해주세요.
                  </p>
                )}
              </div>
              <details className="rounded-md border p-3" open>
                <summary className="cursor-pointer font-medium">
                  영어·중국어 참고 번역
                </summary>
                <p className="mt-2 text-sm text-muted-foreground">
                  한국어 원문이 기준 문서이며 번역은 참고용입니다. 새 버전에서는 이전 번역을 자동으로 이어받지 않습니다.
                </p>
                <div className="mt-4 space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="privacy-policy-content-en">English reference translation</Label>
                    <Textarea
                      id="privacy-policy-content-en"
                      value={contentEn}
                      onChange={(event) => setContentEn(event.target.value)}
                      rows={12}
                      className="min-h-64 whitespace-pre-wrap font-mono text-sm"
                      data-testid="textarea-privacy-policy-en"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="privacy-policy-content-zh">中文参考译文</Label>
                    <Textarea
                      id="privacy-policy-content-zh"
                      value={contentZh}
                      onChange={(event) => setContentZh(event.target.value)}
                      rows={12}
                      className="min-h-64 whitespace-pre-wrap font-mono text-sm"
                      data-testid="textarea-privacy-policy-zh"
                    />
                  </div>
                </div>
              </details>
              <details className="rounded-md border p-3">
                <summary className="flex cursor-pointer list-none items-center gap-2 font-medium">
                  <History className="h-4 w-4" />
                  게시 버전 이력
                </summary>
                {versionsQuery.isLoading && <p className="mt-3 text-sm text-muted-foreground">이력을 불러오는 중...</p>}
                {versionsQuery.isError && <p className="mt-3 text-sm text-destructive">이력을 불러오지 못했습니다.</p>}
                {versionsQuery.data && (
                  <div className="mt-3 space-y-2">
                    {versionsQuery.data.versions.map((item) => (
                      <div key={item.sequence} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span>
                          {item.version} · 시행일 {item.effectiveDate} · {item.sequence === 0
                            ? '이전 고정본 · 게시일 기록 없음'
                            : `${formatDate(item.publishedAt)} · ${item.publishedByName || '초기 게시'}`}
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setSelectedVersion(item.version)}
                          data-testid={`button-view-privacy-policy-version-${item.version}`}
                        >
                          원문 보기
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </details>
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>닫기</Button>
            {!isPreviewOpen && (
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsPreviewOpen(true)}
                data-testid="button-preview-privacy-policy"
              >
                <Eye className="mr-2 h-4 w-4" />
                공개 화면 미리보기
              </Button>
            )}
            {!isPreviewOpen && (
              <Button
                type="button"
                onClick={() => publishMutation.mutate()}
                disabled={
                  publishMutation.isPending ||
                  currentPolicyQuery.isLoading ||
                  currentPolicyQuery.isError ||
                  !content.trim() ||
                  !version.trim() ||
                  !effectiveDate.trim() ||
                  !metadataMatches
                }
                data-testid="button-publish-privacy-policy"
              >
                {publishMutation.isPending
                  ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  : <Save className="mr-2 h-4 w-4" />}
                게시
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={selectedVersion !== null} onOpenChange={(open) => !open && setSelectedVersion(null)}>
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {selectedVersionQuery.data
                ? `개인정보처리방침 ${selectedVersionQuery.data.version}`
                : `개인정보처리방침 ${selectedVersion || ''}`}
            </DialogTitle>
            <DialogDescription>
              {selectedVersionQuery.data
                ? selectedVersionQuery.data.sequence === 0
                  ? `시행일 ${selectedVersionQuery.data.effectiveDate} · 이전 고정본 · 게시일 기록 없음`
                  : `시행일 ${selectedVersionQuery.data.effectiveDate} · ${formatDate(selectedVersionQuery.data.publishedAt)} · ${selectedVersionQuery.data.publishedByName || '초기 게시'}`
                : '이전 게시 문안입니다.'}
            </DialogDescription>
          </DialogHeader>
          {selectedVersionQuery.isLoading && <p className="py-8 text-center text-sm text-muted-foreground">원문을 불러오는 중...</p>}
          {selectedVersionQuery.isError && <p role="alert" className="py-8 text-center text-sm text-destructive">원문을 불러오지 못했습니다.</p>}
          {selectedVersionQuery.data && (
            <pre className="max-h-[65vh] overflow-y-auto whitespace-pre-wrap break-words rounded-md border bg-muted/20 p-4 font-sans text-sm leading-7">
              {selectedVersionQuery.data.content}
            </pre>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setSelectedVersion(null)}>닫기</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}