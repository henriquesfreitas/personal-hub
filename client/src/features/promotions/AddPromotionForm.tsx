import React, { useMemo, useState, type SyntheticEvent } from 'react';
import { Loader2, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { detectStorePreview, promotionsCopy, type PromotionsLanguage } from '@/i18n/promotions';
import type { CreatePromotionData } from '@/types/promotion';

interface AddPromotionFormProps {
  language: PromotionsLanguage;
  isPending: boolean;
  onSubmit: (data: CreatePromotionData) => Promise<boolean>;
}

export function AddPromotionForm({
  language,
  isPending,
  onSubmit,
}: AddPromotionFormProps): React.JSX.Element {
  const copy = promotionsCopy[language];
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [targetPrice, setTargetPrice] = useState('');
  const [notes, setNotes] = useState('');

  const previewStore = useMemo(() => detectStorePreview(url), [url]);

  async function handleSubmit(event: SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const parsedTarget = Number(targetPrice);
    if (!name.trim() || !url.trim() || !Number.isFinite(parsedTarget) || parsedTarget <= 0) {
      return;
    }
    const created = await onSubmit({
      name: name.trim(),
      url: url.trim(),
      targetPrice: parsedTarget,
      notes: notes.trim() || null,
      checkImmediately: true,
    });
    if (created) {
      setName('');
      setUrl('');
      setTargetPrice('');
      setNotes('');
    }
  }

  return (
    <section className="rounded-xl border bg-card p-4 shadow-sm sm:p-6">
      <h3 className="mb-4 text-base font-semibold">{copy.addItemTitle}</h3>
      <form
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <label className="grid gap-1.5 text-sm font-medium">
          {copy.productName}
          <Input
            required
            maxLength={200}
            value={name}
            placeholder={copy.productNamePlaceholder}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        <label className="grid gap-1.5 text-sm font-medium lg:col-span-2">
          <span className="flex items-center justify-between gap-2">
            <span>{copy.productUrl}</span>
            {previewStore && (
              <span className="text-xs font-normal text-muted-foreground">
                {copy.detectedStore}{' '}
                <Badge variant="outline" className="ml-1">
                  {copy.stores[previewStore]}
                </Badge>
              </span>
            )}
          </span>
          <Input
            required
            type="url"
            maxLength={2048}
            value={url}
            placeholder={copy.productUrlPlaceholder}
            onChange={(event) => {
              setUrl(event.target.value);
            }}
          />
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          {copy.targetPrice}
          <Input
            required
            type="number"
            step="0.01"
            min="0.01"
            value={targetPrice}
            placeholder="499.90"
            onChange={(event) => {
              setTargetPrice(event.target.value);
            }}
          />
        </label>
        <label className="grid gap-1.5 text-sm font-medium sm:col-span-2 lg:col-span-3">
          {copy.notes}
          <Input
            maxLength={1000}
            value={notes}
            placeholder={copy.notesPlaceholder}
            onChange={(event) => {
              setNotes(event.target.value);
            }}
          />
        </label>
        <div className="flex items-end">
          <Button type="submit" className="w-full" disabled={isPending}>
            {isPending ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {copy.adding}
              </>
            ) : (
              <>
                <Plus className="mr-2 h-4 w-4" />
                {copy.addButton}
              </>
            )}
          </Button>
        </div>
      </form>
    </section>
  );
}
