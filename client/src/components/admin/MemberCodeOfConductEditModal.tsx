import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History, Loader2, Save } from 'lucide-react';
import { apiRequest, fetchJson } from '@/lib/queryClient';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { PostWithTranslations } from '@shared/schema';

type PolicyVersionSummary = {
  version: number;
  title: string;
  publishedAt: string;
  publishedByName: string | null;
};

type PolicyVersionDetail = PolicyVersionSummary & {
  content: string;
  contentEn: string | null;
  contentZh: string | null;
};

const versionsPath = '/api/admin/policies/member-code-of-conduct/versions';
const versionPath = (version: number) => `${versionsPath}/${version}`;
const currentPolicyPath = '/api/policies/member-code-of-conduct';

export function MemberCodeOfConductEditModal({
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
  const [content, setContent] = useState('');
  const [contentEn, setContentEn] = useState('');
  const [contentZh, setContentZh] = useState('');
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const translation = page.translations.find((item) => item.locale === 'ko');

  const currentPolicyQuery = useQuery<PolicyVersionDetail>({
    queryKey: [currentPolicyPath],
    queryFn: ({ signal }) => fetchJson(currentPolicyPath, { signal }),
    enabled: isOpen,
    retry: false,
  });

  useEffect(() => {
    setContent(currentPolicyQuery.data?.content || translation?.content || '');
    setContentEn(currentPolicyQuery.data?.contentEn || '');
    setContentZh(currentPolicyQuery.data?.contentZh || '');
  }, [currentPolicyQuery.data, page, translation?.content, isOpen]);

  const versionsQuery = useQuery<{ versions: PolicyVersionSummary[] }>({
    queryKey: [versionsPath],
    queryFn: async () => {
      const response = await apiRequest('GET', versionsPath);
      return response.json();
    },
    enabled: isOpen,
  });

  const selectedVersionQuery = useQuery<PolicyVersionDetail>({
    queryKey: [versionPath(selectedVersion || 0)],
    queryFn: async () => {
      const response = await apiRequest('GET', versionPath(selectedVersion!));
      return response.json();
    },
    enabled: selectedVersion !== null,
  });

  const publishMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest(
        'POST',
        '/api/admin/policies/member-code-of-conduct/publish',
        { content, contentEn, contentZh },
      );
      return response.json() as Promise<{ version: number; publishedAt: string }>;
    },
    onSuccess: (published) => {
      queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
      queryClient.invalidateQueries({ queryKey: [versionsPath] });
      queryClient.invalidateQueries({ queryKey: [currentPolicyPath] });
      toast({
        title: '행동강령 게시 완료',
        description: `게시 버전 ${published.version}이 적용되었습니다.`,
      });
      onClose();
    },
    onError: () => {
      toast({
        title: '행동강령 게시 실패',
        description: '게시 권한과 입력 내용을 확인한 뒤 다시 시도해주세요.',
        variant: 'destructive',
      });
    },
  });

  const formatDate = (value: string) =>
    new Date(value).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{page.translations.find((item) => item.locale === 'ko')?.title || 'KSCC 회원 행동강령 및 윤리규정'}</DialogTitle>
          <DialogDescription>
            한국어 원문이 기준 문서입니다. 영어·중국어는 참고 번역이며, 새 한국어 버전을 게시하면 번역을 다시 입력해야 합니다. 한국어 문안이 바뀌지 않은 번역 수정은 현재 버전에 반영됩니다.
          </DialogDescription>
        </DialogHeader>

        {currentPolicyQuery.isError && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 p-3 text-sm text-destructive">
            <span>현재 게시본을 불러오지 못했습니다. 최신 문안을 확인하기 전에는 게시할 수 없습니다.</span>
            <Button type="button" size="sm" variant="outline" onClick={() => currentPolicyQuery.refetch()}>
              다시 시도
            </Button>
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor="member-code-of-conduct-content">한국어 전문</Label>
          <Textarea
            id="member-code-of-conduct-content"
            value={content}
            onChange={(event) => {
              const nextContent = event.target.value;
              setContent(nextContent);
              if (nextContent !== currentPolicyQuery.data?.content) {
                setContentEn('');
                setContentZh('');
              }
            }}
            rows={24}
            className="min-h-[50vh] whitespace-pre-wrap"
            data-testid="textarea-member-code-of-conduct"
          />
        </div>

        <details className="rounded-md border p-3" open>
          <summary className="cursor-pointer font-medium">영어·중국어 참고 번역</summary>
          <p className="mt-2 text-sm text-muted-foreground">
            한국어 원문이 기준입니다. 번역이 비어 있으면 가입 화면에서 한국어 원문을 표시합니다.
          </p>
          <div className="mt-4 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="member-code-of-conduct-en">English reference translation</Label>
              <Textarea
                id="member-code-of-conduct-en"
                value={contentEn}
                onChange={(event) => setContentEn(event.target.value)}
                rows={14}
                className="min-h-64 whitespace-pre-wrap"
                data-testid="textarea-member-code-of-conduct-en"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="member-code-of-conduct-zh">中文参考译文</Label>
              <Textarea
                id="member-code-of-conduct-zh"
                value={contentZh}
                onChange={(event) => setContentZh(event.target.value)}
                rows={14}
                className="min-h-64 whitespace-pre-wrap"
                data-testid="textarea-member-code-of-conduct-zh"
              />
            </div>
          </div>
        </details>

        <details className="rounded-md border p-3">
          <summary className="flex cursor-pointer list-none items-center gap-2 font-medium">
            <History className="h-4 w-4" />
            게시 버전 이력
          </summary>
          {versionsQuery.isLoading && (
            <p className="mt-3 text-sm text-muted-foreground">버전 이력을 불러오는 중...</p>
          )}
          {versionsQuery.isError && (
            <p className="mt-3 text-sm text-destructive">버전 이력을 불러오지 못했습니다.</p>
          )}
          {versionsQuery.data && (
            <div className="mt-3 space-y-2">
              {versionsQuery.data.versions.map((version) => (
                <div key={version.version} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span>
                    버전 {version.version} · {formatDate(version.publishedAt)} · {version.publishedByName || '초기 게시'}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setSelectedVersion(version.version)}
                    data-testid={`button-view-member-code-of-conduct-version-${version.version}`}
                  >
                    원문 보기
                  </Button>
                </div>
              ))}
            </div>
          )}
        </details>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>취소</Button>
          <Button
            type="button"
            onClick={() => publishMutation.mutate()}
            disabled={publishMutation.isPending || currentPolicyQuery.isLoading || currentPolicyQuery.isError || !content.trim()}
            data-testid="button-publish-member-code-of-conduct"
          >
            {publishMutation.isPending
              ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              : <Save className="mr-2 h-4 w-4" />}
            게시
          </Button>
        </DialogFooter>
      </DialogContent>

      <Dialog
        open={selectedVersion !== null}
        onOpenChange={(open) => !open && setSelectedVersion(null)}
      >
        <DialogContent className="max-h-[90vh] max-w-3xl">
          <DialogHeader>
            <DialogTitle>행동강령 버전 {selectedVersion}</DialogTitle>
            <DialogDescription>
              {selectedVersionQuery.data
                ? `${formatDate(selectedVersionQuery.data.publishedAt)} · ${selectedVersionQuery.data.publishedByName || '초기 게시'}`
                : '이 버전으로 동의한 회원은 이 문안을 확인했습니다.'}
            </DialogDescription>
          </DialogHeader>
          {selectedVersionQuery.isLoading && (
            <p className="py-8 text-center text-sm text-muted-foreground">원문을 불러오는 중...</p>
          )}
          {selectedVersionQuery.isError && (
            <p className="py-8 text-center text-sm text-destructive">원문을 불러오지 못했습니다.</p>
          )}
          {selectedVersionQuery.data && (
            <div className="max-h-[65vh] overflow-y-auto rounded-md border bg-muted/20 p-4 text-sm leading-7 whitespace-pre-wrap">
              {selectedVersionQuery.data.content}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setSelectedVersion(null)}>닫기</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Dialog>
  );
}