import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { OwnMemberDto, MemberProfile } from '@shared/schema';
import { memberProfileSchema } from '@shared/schema';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { apiRequest } from '@/lib/queryClient';
import { useToast } from '@/hooks/use-toast';
import { setObjectAcl } from '@/components/admin/uploadHelpers';

interface MemberProfileFormProps {
  member: OwnMemberDto;
  onSuccess: () => void;
}

type BrochureKind = 'company' | 'product';
type PendingBrochure = { objectPath: string; fileName: string } | null | undefined;

export function MemberProfileForm({ member, onSuccess }: MemberProfileFormProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [uploading, setUploading] = useState<BrochureKind | null>(null);
  const [uploadError, setUploadError] = useState('');
  const [pendingBrochures, setPendingBrochures] = useState<
    Record<BrochureKind, PendingBrochure>
  >({ company: undefined, product: undefined });
  const form = useForm<MemberProfile>({
    resolver: zodResolver(memberProfileSchema) as any,
    defaultValues: {
      companyName: member.companyName,
      industry: member.industry,
      country: member.country,
      city: member.city,
      address: member.address,
      phone: member.phone || '',
      website: member.website || '',
      description: member.description || '',
      representativeServices: member.representativeServices || '',
      featuredProducts: member.featuredProducts || '',
      companyBrochureUrl: undefined,
      companyBrochureName: member.companyBrochureName,
      productBrochureUrl: undefined,
      productBrochureName: member.productBrochureName,
      logo: member.logo || '',
      contactPerson: member.contactPerson,
      contactEmail: member.contactEmail,
      contactPhone: member.contactPhone || '',
    },
  });
  const logoUrl = form.watch('logo');

  const updateMutation = useMutation({
    mutationFn: (data: Partial<MemberProfile>) =>
      apiRequest('PUT', `/api/members/${member.id}`, data),
    onSuccess: async () => {
      toast({ title: '회원사 프로필이 업데이트되었습니다' });
      await queryClient.invalidateQueries({ queryKey: ['/api/members/me'] });
      await queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] === '/api/members',
      });
      onSuccess();
    },
    onError: (error) => {
      toast({
        title: '프로필 업데이트 실패',
        description: error instanceof Error ? error.message : '다시 시도해 주세요.',
        variant: 'destructive',
      });
    },
  });

  const uploadBrochure = async (file: File, kind: BrochureKind) => {
    setUploadError('');
    if (file.type !== 'application/pdf' || file.size > 20 * 1024 * 1024) {
      setUploadError('PDF 파일만 첨부할 수 있으며, 파일 크기는 20MB 이하여야 합니다.');
      return;
    }

    setUploading(kind);
    try {
      const response = await apiRequest('POST', '/api/objects/upload', {
        contentType: file.type,
      });
      const upload = await response.json() as {
        uploadURL: string;
        objectPath: string;
        uploadIntent: string;
      };
      const putResponse = await fetch(upload.uploadURL, {
        method: 'PUT',
        headers: { 'Content-Type': file.type },
        body: file,
      });
      if (!putResponse.ok) throw new Error('업로드 실패');
      await setObjectAcl(upload.objectPath, 'private', upload.uploadIntent);

      const urlField = kind === 'company' ? 'companyBrochureUrl' : 'productBrochureUrl';
      form.setValue(urlField, upload.objectPath, { shouldDirty: true, shouldValidate: true });
      setPendingBrochures((current) => ({
        ...current,
        [kind]: { objectPath: upload.objectPath, fileName: file.name },
      }));
    } catch {
      setUploadError('파일을 업로드하지 못했습니다. 다시 시도해 주세요.');
    } finally {
      setUploading(null);
    }
  };

  const submit = (data: MemberProfile) => {
    const {
      companyBrochureUrl: _companyBrochureUrl,
      companyBrochureName: _companyBrochureName,
      productBrochureUrl: _productBrochureUrl,
      productBrochureName: _productBrochureName,
      ...profileData
    } = data;
    const payload: Partial<MemberProfile> = { ...profileData };

    if (pendingBrochures.company !== undefined) {
      payload.companyBrochureUrl = pendingBrochures.company?.objectPath ?? null;
      payload.companyBrochureName = pendingBrochures.company?.fileName ?? null;
    }
    if (pendingBrochures.product !== undefined) {
      payload.productBrochureUrl = pendingBrochures.product?.objectPath ?? null;
      payload.productBrochureName = pendingBrochures.product?.fileName ?? null;
    }
    updateMutation.mutate(payload);
  };

  const brochureFields = [
    {
      kind: 'company' as const,
      label: '회사 소개서',
      url: member.companyBrochureUrl,
      fileName: member.companyBrochureName,
    },
    {
      kind: 'product' as const,
      label: '제품 소개서',
      url: member.productBrochureUrl,
      fileName: member.productBrochureName,
    },
  ];

  return (
    <form onSubmit={form.handleSubmit(submit)} className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className="form-label">회사명</label>
          <Input {...form.register('companyName')} />
        </div>
        <div>
          <label className="form-label">업종</label>
          <Input {...form.register('industry')} />
        </div>
        <div>
          <label className="form-label">국가</label>
          <Input {...form.register('country')} />
        </div>
        <div>
          <label className="form-label">도시</label>
          <Input {...form.register('city')} />
        </div>
      </div>
      <div>
        <label className="form-label">주소</label>
        <Input {...form.register('address')} />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className="form-label">전화</label>
          <Input {...form.register('phone')} />
        </div>
        <div>
          <label className="form-label">웹사이트</label>
          <Input {...form.register('website')} placeholder="예: example.com 또는 https://example.com" />
          {form.formState.errors.website && (
            <p className="mt-1 text-sm text-destructive">{form.formState.errors.website.message}</p>
          )}
        </div>
      </div>
      <div>
        <label className="form-label">로고 URL</label>
        <Input {...form.register('logo')} placeholder="예: example.com/logo.png" />
        {logoUrl && (
          <img
            src={logoUrl}
            alt={`${member.companyName} 로고 미리보기`}
            className="mt-2 h-12 object-contain"
            onError={(event) => {
              event.currentTarget.style.display = 'none';
            }}
          />
        )}
        {form.formState.errors.logo && (
          <p className="mt-1 text-sm text-destructive">{form.formState.errors.logo.message}</p>
        )}
      </div>
      <div>
        <label className="form-label">회사 소개</label>
        <Textarea {...form.register('description')} rows={3} />
      </div>
      <div>
        <label className="form-label">대표 서비스</label>
        <Textarea
          {...form.register('representativeServices')}
          rows={3}
          maxLength={3000}
          placeholder="서비스를 줄바꿈으로 구분해 입력하세요."
        />
      </div>
      <div>
        <label className="form-label">대표 제품</label>
        <Textarea
          {...form.register('featuredProducts')}
          rows={3}
          maxLength={3000}
          placeholder="제품·브랜드를 줄바꿈으로 구분해 입력하세요."
        />
      </div>
      {brochureFields.map(({ kind, label, url, fileName }) => {
        const pending = pendingBrochures[kind];
        const isRemoved = pending === null;
        const visibleName = pending && pending !== null ? pending.fileName : fileName;
        return (
          <div key={kind} className="space-y-2 rounded-lg border p-3">
            <label className="form-label">{label} PDF (최대 20MB)</label>
            <input
              type="file"
              accept="application/pdf,.pdf"
              disabled={uploading !== null}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void uploadBrochure(file, kind);
                event.currentTarget.value = '';
              }}
              className="block w-full text-sm"
            />
            {!isRemoved && (pending || url) && (
              <div className="flex items-center justify-between gap-3 text-sm">
                {pending ? (
                  <span className="truncate">{visibleName || label}</span>
                ) : (
                  <a
                    href={url || undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="truncate text-primary underline"
                  >
                    {visibleName || label}
                  </a>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    form.setValue(
                      kind === 'company' ? 'companyBrochureUrl' : 'productBrochureUrl',
                      null,
                      { shouldDirty: true, shouldValidate: true },
                    );
                    setPendingBrochures((current) => ({ ...current, [kind]: null }));
                  }}
                >
                  제거
                </Button>
              </div>
            )}
            {uploading === kind && <p className="text-xs text-muted-foreground">업로드 중...</p>}
          </div>
        );
      })}
      {uploadError && <p role="alert" className="text-sm text-destructive">{uploadError}</p>}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className="form-label">담당자</label>
          <Input {...form.register('contactPerson')} />
        </div>
        <div>
          <label className="form-label">담당자 이메일</label>
          <Input type="email" {...form.register('contactEmail')} />
          {form.formState.errors.contactEmail && (
            <p className="mt-1 text-sm text-destructive">{form.formState.errors.contactEmail.message}</p>
          )}
        </div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={updateMutation.isPending || uploading !== null}>
          {updateMutation.isPending ? '저장 중...' : '저장'}
        </Button>
        <Button type="button" variant="outline" onClick={onSuccess}>
          취소
        </Button>
      </div>
    </form>
  );
}
