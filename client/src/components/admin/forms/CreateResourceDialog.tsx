import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Upload } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { ObjectUploader } from '@/components/ObjectUploader';
import RichTextEditor from '@/components/RichTextEditor';
import type { UploadResult } from '@uppy/core';
import { type ResourceFormData } from '@/lib/adminPostMappers';
import { RESOURCE_CATEGORY_OPTIONS, resourceSchema } from '../adminSchemas';
import { getResourceObjectAclVisibility, getUploadParameters, setObjectAcl } from '../uploadHelpers';
import { useCreateResourcePost } from '@/hooks/useAdminMutations';
import { enforceCreatePublishPermission } from '@/lib/adminPermissions';

interface CreateResourceDialogProps {
  onSuccess: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CreateResourceDialog({ onSuccess, open, onOpenChange }: CreateResourceDialogProps) {
  const [fileUrl, setFileUrl] = useState('');
  const { toast } = useToast();
  const { user, isAdmin, hasPermission } = useAuth();
  const canPublish = isAdmin || hasPermission('resource.publish');

  const { register, handleSubmit, formState: { errors }, reset, setValue, watch } = useForm<z.input<typeof resourceSchema>, unknown, z.output<typeof resourceSchema>>({
    resolver: zodResolver(resourceSchema),
    defaultValues: {
      title: '',
      excerpt: '',
      content: '',
      titleZh: '',
      excerptZh: '',
      contentZh: '',
      category: '',
      contentType: 'document',
      region: '',
      industry: '',
      sourceName: '',
      sourceUrl: '',
      sourcePublishedAt: '',
      dataAsOf: '',
      lastVerifiedAt: '',
      reviewDueAt: '',
      applicationStartAt: '',
      applicationEndAt: '',
      resourceStatus: '',
      reviewStatus: 'pending',
      externalUrl: '',
      documentKind: '',
      documentLanguage: '',
      version: '',
      tags: [],
      fileUrl: '',
      visibility: 'public',
      isPublished: false,
    }
  });

  const isPublished = watch('isPublished') ?? false;
  const visibility = watch('visibility') ?? 'public';
  const category = watch('category');

  const handleFileUpload = async (result: UploadResult<Record<string, unknown>, Record<string, unknown>>) => {
    if (result.successful && result.successful.length > 0) {
      const objectPath = window.__lastUploadObjectPath || '';
      if (objectPath) {
        await setObjectAcl(objectPath, getResourceObjectAclVisibility(visibility, isPublished));
        setFileUrl(objectPath);
        setValue('fileUrl', objectPath);
        toast({ title: '파일 업로드 완료!' });
      }
    }
  };

  const createMutation = useCreateResourcePost({
    userId: user?.id || '',
    onSuccess: () => {
      reset();
      setFileUrl('');
      onOpenChange(false);
      onSuccess();
    },
  });

  const onSubmit = (data: z.infer<typeof resourceSchema>) => {
    createMutation.mutate({
      ...data,
      excerpt: data.excerpt || '',
      isPublished: enforceCreatePublishPermission(canPublish, data.isPublished),
      _uploadedFileUrl: fileUrl,
    } as ResourceFormData & { _uploadedFileUrl: string });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>새 자료 생성</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div>
            <label className="form-label">제목</label>
            <Input {...register('title')} data-testid="input-resource-title" />
            {errors.title && <p className="text-sm text-destructive mt-1">{errors.title.message}</p>}
          </div>

          <div>
            <label className="form-label">설명</label>
            <Textarea {...register('excerpt')} data-testid="textarea-resource-excerpt" />
            {errors.excerpt && <p className="text-sm text-destructive mt-1">{errors.excerpt?.message}</p>}
          </div>

          <div>
            <label className="form-label">상세 내용</label>
            <RichTextEditor
              value={watch('content') || ''}
              onChange={(value) => setValue('content', value)}
              data-testid="editor-resource-content"
            />
          </div>

          <div>
            <label className="form-label">카테고리</label>
            <Select
              value={category}
              onValueChange={(value) => setValue('category', value, { shouldValidate: true, shouldDirty: true })}
            >
              <SelectTrigger data-testid="select-resource-category">
                <SelectValue placeholder="카테고리 선택" />
              </SelectTrigger>
              <SelectContent>
                {RESOURCE_CATEGORY_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errors.category && <p className="text-sm text-destructive mt-1">{errors.category.message}</p>}
          </div>

          <div className="rounded-lg border p-4 space-y-4">
            <h3 className="font-semibold">정보센터 분류와 출처</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="form-label">콘텐츠 유형
                <Select value={watch('contentType')} onValueChange={(value) => setValue('contentType', value as 'region' | 'industry' | 'guide' | 'policy' | 'document' | 'article')}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="region">지역 소개</SelectItem>
                    <SelectItem value="industry">산업·시장 동향</SelectItem>
                    <SelectItem value="guide">무역·통관 가이드</SelectItem>
                    <SelectItem value="policy">지원사업·정책</SelectItem>
                    <SelectItem value="document">자료실 문서</SelectItem>
                    <SelectItem value="article">브리핑·분석</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label className="form-label">적용 지역<Input {...register('region')} placeholder="쓰촨성, 충칭시, 한국·중국" /></label>
              <label className="form-label">산업<Input {...register('industry')} placeholder="전자정보, 자동차·모빌리티" /></label>
              <label className="form-label">자료 상태<Input {...register('resourceStatus')} placeholder="상시 안내, 접수 중 등" /></label>
              <label className="form-label">검토 상태
                <Select value={watch('reviewStatus')} onValueChange={(value) => setValue('reviewStatus', value as 'pending' | 'approved' | 'changes_requested')}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">검토 대기</SelectItem>
                    <SelectItem value="approved">검토 완료</SelectItem>
                    <SelectItem value="changes_requested">수정 요청</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label className="form-label">출처 기관<Input {...register('sourceName')} /></label>
              <label className="form-label">출처 URL<Input type="url" {...register('sourceUrl')} /></label>
              <label className="form-label">외부 원문 또는 자료 URL<Input type="url" {...register('externalUrl')} /></label>
              <label className="form-label">원문 게시일<Input type="date" {...register('sourcePublishedAt')} /></label>
              <label className="form-label">자료 기준일<Input type="date" {...register('dataAsOf')} /></label>
              <label className="form-label">마지막 검토일<Input type="date" {...register('lastVerifiedAt')} /></label>
              <label className="form-label">다음 검토 예정일<Input type="date" {...register('reviewDueAt')} /></label>
              <label className="form-label">신청 시작일<Input type="date" {...register('applicationStartAt')} /></label>
              <label className="form-label">신청 마감일<Input type="date" {...register('applicationEndAt')} /></label>
              <label className="form-label">문서 유형<Input {...register('documentKind')} placeholder="KSCC 자체 제작, 기관 원문 링크 등" /></label>
              <label className="form-label">문서 언어<Input {...register('documentLanguage')} placeholder="한국어, 中文" /></label>
              <label className="form-label">버전<Input {...register('version')} /></label>
            </div>
          </div>

          <div className="rounded-lg border p-4 space-y-4">
            <h3 className="font-semibold">중국어 번역</h3>
            <label className="form-label">중국어 제목<Input {...register('titleZh')} /></label>
            <label className="form-label">중국어 요약<Textarea {...register('excerptZh')} /></label>
            <div>
              <label className="form-label">중국어 상세 내용</label>
              <RichTextEditor value={watch('contentZh') || ''} onChange={(value) => setValue('contentZh', value)} />
            </div>
          </div>

          <div>
            <label className="form-label">첨부파일</label>
            <div className="flex gap-2 mb-4">
              <ObjectUploader
                maxNumberOfFiles={1}
                maxFileSize={104857600}
                onGetUploadParameters={getUploadParameters}
                onComplete={handleFileUpload}
                buttonClassName="whitespace-nowrap"
              >
                <Upload className="h-4 w-4 mr-2" />
                파일 선택
              </ObjectUploader>
            </div>
            {fileUrl && (
              <p className="text-sm text-muted-foreground">
                선택된 파일: <a href={fileUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">{fileUrl}</a>
              </p>
            )}
          </div>

          <div className="flex items-center space-x-2">
            <Switch checked={isPublished} onCheckedChange={(c) => setValue('isPublished', c)} disabled={!canPublish} data-testid="switch-resource-published" />
            <span className="text-sm">{isPublished ? '발행됨' : '초안'}</span>
          </div>

          <div>
            <label className="form-label">공개 범위</label>
            <Select value={visibility} onValueChange={(value) => {
              setValue('visibility', value as 'public' | 'members' | 'premium');
              if (fileUrl) {
                void setObjectAcl(fileUrl, getResourceObjectAclVisibility(value as 'public' | 'members' | 'premium', isPublished));
              }
            }}>
              <SelectTrigger data-testid="select-resource-visibility">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="public">공개</SelectItem>
                <SelectItem value="members">회원 전용</SelectItem>
                <SelectItem value="premium">프리미엄 회원 전용</SelectItem>
              </SelectContent>
            </Select>
            {errors.visibility && <p className="text-sm text-destructive mt-1">{errors.visibility.message}</p>}
          </div>

          <div className="flex gap-2">
            <Button type="submit" disabled={createMutation.isPending} data-testid="button-submit-resource">
              {createMutation.isPending ? '생성 중...' : '생성'}
            </Button>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              취소
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
