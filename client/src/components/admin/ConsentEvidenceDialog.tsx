import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Download, FileCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { apiRequest } from '@/lib/queryClient';

type ConsentEvidenceSubjectType = 'account' | 'inquiry';
type ConsentEvidenceResponse = {
  subject: {
    type: ConsentEvidenceSubjectType;
    id: string;
  };
  evidence: Array<{
    id: string;
    purpose: string;
    policyVersion: string;
    consentedAt: string;
  }>;
};

const purposeLabels: Record<string, string> = {
  account_terms: '이용약관',
  account_privacy: '개인정보 처리방침',
  account_code_of_conduct: '회원 행동강령 전문 확인',
  account_code_of_conduct_procedure: '행동강령 위반 처리 절차',
  inquiry_privacy: '문의 개인정보 처리방침',
};

function evidencePath(subjectType: ConsentEvidenceSubjectType, subjectId: string) {
  const resource = subjectType === 'account' ? 'users' : 'inquiries';
  return `/api/admin/${resource}/${encodeURIComponent(subjectId)}/consent-evidence`;
}

function formatDate(value: string | Date) {
  return new Date(value).toLocaleString('ko-KR', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function ConsentEvidenceDialog({
  subjectType,
  subjectId,
  title,
  open,
  onOpenChange,
}: {
  subjectType: ConsentEvidenceSubjectType;
  subjectId: string;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { toast } = useToast();
  const [selectedConductVersion, setSelectedConductVersion] = useState<number | null>(null);
  const [selectedPrivacyVersion, setSelectedPrivacyVersion] = useState<string | null>(null);
  useEffect(() => {
    if (!open) {
      setSelectedConductVersion(null);
      setSelectedPrivacyVersion(null);
    }
  }, [open]);
  const path = evidencePath(subjectType, subjectId);
  const evidenceQuery = useQuery<ConsentEvidenceResponse>({
    queryKey: [path],
    queryFn: async () => {
      const response = await apiRequest('GET', path);
      return response.json();
    },
    enabled: open,
  });
  const policyVersionPath = selectedConductVersion === null
    ? ''
    : `/api/admin/policies/member-code-of-conduct/versions/${selectedConductVersion}`;
  const policyVersionQuery = useQuery<{
    version: number;
    title: string;
    content: string;
    publishedAt: string;
    publishedByName: string;
  }>({
    queryKey: [policyVersionPath],
    queryFn: async () => {
      const response = await apiRequest('GET', policyVersionPath);
      return response.json();
    },
    enabled: selectedConductVersion !== null,
  });
  const privacyPolicyVersionPath = selectedPrivacyVersion === null
    ? ''
    : `/api/admin/policies/privacy/versions/${encodeURIComponent(selectedPrivacyVersion)}`;
  const privacyPolicyVersionQuery = useQuery<{
    version: string;
    effectiveDate: string;
    title: string;
    content: string;
    publishedAt: string;
    publishedByName: string;
  }>({
    queryKey: [privacyPolicyVersionPath],
    queryFn: async () => {
      const response = await apiRequest('GET', privacyPolicyVersionPath);
      return response.json();
    },
    enabled: selectedPrivacyVersion !== null,
  });

  const handleExport = async () => {
    try {
      const response = await apiRequest('GET', `${path}/export`);
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `consent-evidence-${subjectType}-${subjectId}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.URL.revokeObjectURL(url);
      toast({ title: '동의 기록을 CSV로 다운로드했습니다.' });
    } catch {
      toast({
        title: '동의 기록 다운로드 실패',
        description: '관리자 권한을 확인하고 다시 시도해주세요.',
        variant: 'destructive',
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileCheck className="h-5 w-5" />
            {title} 동의 기록
          </DialogTitle>
          <DialogDescription>
            동의 기록은 각 문서에 동의한 목적, 정책 버전, 동의 시각을 뜻합니다.
            이 기록을 확인하거나 CSV로 다운로드한 내역은 관리자 감사 기록에 남습니다.
            행동강령 동의 문안은 해당 버전 원문과 함께 내보내며, 회원·문의인의 연락처 등 개인정보는 포함하지 않습니다.
          </DialogDescription>
        </DialogHeader>

        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            onClick={handleExport}
            disabled={evidenceQuery.isLoading || evidenceQuery.isError}
            data-testid={`button-export-consent-evidence-${subjectType}-${subjectId}`}
          >
            <Download className="mr-2 h-4 w-4" />
            CSV 다운로드
          </Button>
        </div>

        {evidenceQuery.isLoading && (
          <p className="py-8 text-center text-sm text-muted-foreground">동의 기록을 불러오는 중...</p>
        )}
        {evidenceQuery.isError && (
          <p className="py-8 text-center text-sm text-destructive">동의 기록을 불러오지 못했습니다.</p>
        )}
        {evidenceQuery.data && (
          evidenceQuery.data.evidence.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>동의 목적</TableHead>
                  <TableHead>정책 버전</TableHead>
                  <TableHead>동의 문안</TableHead>
                  <TableHead>동의 시각</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {evidenceQuery.data.evidence.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell>{purposeLabels[entry.purpose] || entry.purpose}</TableCell>
                    <TableCell>{entry.policyVersion}</TableCell>
                    <TableCell>
                      {entry.purpose === 'account_code_of_conduct' ||
                      entry.purpose === 'account_code_of_conduct_procedure' ? (
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="h-auto p-0"
                          onClick={() => {
                            const version = Number(entry.policyVersion);
                            if (Number.isInteger(version) && version > 0) setSelectedConductVersion(version);
                          }}
                          data-testid={`button-view-consented-policy-${entry.policyVersion}`}
                        >
                          원문 보기
                        </Button>
                      ) : entry.purpose === 'account_privacy' || entry.purpose === 'inquiry_privacy' ? (
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="h-auto p-0"
                          onClick={() => setSelectedPrivacyVersion(entry.policyVersion)}
                          data-testid={`button-view-consented-privacy-policy-${entry.policyVersion}`}
                        >
                          원문 보기
                        </Button>
                      ) : '—'}
                    </TableCell>
                    <TableCell>{formatDate(entry.consentedAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="py-8 text-center text-sm text-muted-foreground">
              저장된 동의 기록이 없습니다.
            </p>
          )
        )}
      </DialogContent>
      <Dialog
        open={selectedConductVersion !== null}
        onOpenChange={(nextOpen) => !nextOpen && setSelectedConductVersion(null)}
      >
        <DialogContent className="max-h-[90vh] max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              {policyVersionQuery.data?.title || `회원 행동강령 버전 ${selectedConductVersion}`}
            </DialogTitle>
            <DialogDescription>
              {policyVersionQuery.data
                ? `게시 ${formatDate(policyVersionQuery.data.publishedAt)} · ${policyVersionQuery.data.publishedByName}`
                : '해당 동의 기록에 연결된 당시 게시 원문입니다.'}
            </DialogDescription>
          </DialogHeader>
          {policyVersionQuery.isLoading && (
            <p className="py-8 text-center text-sm text-muted-foreground">원문을 불러오는 중...</p>
          )}
          {policyVersionQuery.isError && (
            <p className="py-8 text-center text-sm text-destructive">원문을 불러오지 못했습니다.</p>
          )}
          {policyVersionQuery.data && (
            <div className="max-h-[65vh] overflow-y-auto rounded-md border bg-muted/20 p-4 text-sm leading-7 whitespace-pre-wrap">
              {policyVersionQuery.data.content}
            </div>
          )}
          <Button type="button" variant="outline" onClick={() => setSelectedConductVersion(null)}>
            닫기
          </Button>
        </DialogContent>
      </Dialog>

      <Dialog
        open={selectedPrivacyVersion !== null}
        onOpenChange={(isOpen) => !isOpen && setSelectedPrivacyVersion(null)}
      >
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              개인정보처리방침 {privacyPolicyVersionQuery.data?.version || selectedPrivacyVersion}
            </DialogTitle>
            <DialogDescription>
              {privacyPolicyVersionQuery.data
                ? `시행일 ${privacyPolicyVersionQuery.data.effectiveDate} · ${formatDate(privacyPolicyVersionQuery.data.publishedAt)} · ${privacyPolicyVersionQuery.data.publishedByName || '초기 게시'}`
                : '동의 당시 게시된 개인정보처리방침 원문입니다.'}
            </DialogDescription>
          </DialogHeader>
          {privacyPolicyVersionQuery.isLoading && (
            <p className="py-8 text-center text-sm text-muted-foreground">원문을 불러오는 중...</p>
          )}
          {privacyPolicyVersionQuery.isError && (
            <p role="alert" className="py-8 text-center text-sm text-destructive">원문을 불러오지 못했습니다.</p>
          )}
          {privacyPolicyVersionQuery.data && (
            <pre className="max-h-[65vh] overflow-y-auto whitespace-pre-wrap break-words rounded-md border bg-muted/20 p-4 font-sans text-sm leading-7">
              {privacyPolicyVersionQuery.data.content}
            </pre>
          )}
          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={() => setSelectedPrivacyVersion(null)}>닫기</Button>
          </div>
        </DialogContent>
      </Dialog>
    </Dialog>
  );
}