import React, { useState } from 'react';
import { Loader2, Plus, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { AppHeader } from '@/components/AppHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { BudgetDetailPanel } from '@/features/budgets/BudgetDetailPanel';
import { useAuth } from '@/contexts/auth-context';
import { useLanguage } from '@/contexts/language-context';
import {
  useBudget,
  useBudgetUsers,
  useBudgets,
  useCreateBudget,
  useCreateBudgetItem,
  useDeleteBudget,
  useDeleteBudgetItem,
  useUpdateBudgetItem,
  useUpdateBudgetName,
} from '@/hooks/useBudgets';
import { budgetsCopy } from '@/i18n/budgets';
import { formatDateOnly } from '@/lib/format';
import type { BudgetItem, CreateBudgetItemData } from '@/types/budget';

export function BudgetsPage(): React.JSX.Element {
  const { admin } = useAuth();
  const { data: budgets = [], isLoading, isError, refetch } = useBudgets();
  const isBudgetAdmin = admin?.permissions.includes('ADMIN') ?? false;
  const {
    data: budgetUsers = [],
    isLoading: usersLoading,
    isError: usersError,
    refetch: refetchUsers,
  } = useBudgetUsers(isBudgetAdmin);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [selectedBudgetId, setSelectedBudgetId] = useState<string | null>(null);
  const [budgetName, setBudgetName] = useState('');
  const [editingBudgetName, setEditingBudgetName] = useState(false);
  const [editedBudgetName, setEditedBudgetName] = useState('');
  const [editingItem, setEditingItem] = useState<BudgetItem | null>(null);
  const { language } = useLanguage();
  const strings = budgetsCopy[language];

  const effectiveUserId = isBudgetAdmin
    ? (selectedUserId && budgetUsers.some((user) => user.id === selectedUserId)
      ? selectedUserId
      : (budgetUsers[0]?.id ?? null))
    : null;
  const selectedUser = budgetUsers.find((user) => user.id === effectiveUserId) ?? null;
  const visibleBudgets = isBudgetAdmin ? (selectedUser?.budgets ?? []) : budgets;
  const effectiveBudgetId =
    selectedBudgetId && visibleBudgets.some((budget) => budget.id === selectedBudgetId)
      ? selectedBudgetId
      : (visibleBudgets[0]?.id ?? null);
  const selectedBudget = visibleBudgets.find((budget) => budget.id === effectiveBudgetId) ?? null;
  const {
    data: budgetDetails,
    isLoading: itemsLoading,
    isError: itemsError,
  } = useBudget(effectiveBudgetId);

  const createBudgetMutation = useCreateBudget();
  const updateBudgetNameMutation = useUpdateBudgetName();
  const deleteBudgetMutation = useDeleteBudget();
  const createItemMutation = useCreateBudgetItem(effectiveBudgetId ?? '');
  const updateItemMutation = useUpdateBudgetItem(effectiveBudgetId ?? '');
  const deleteItemMutation = useDeleteBudgetItem(effectiveBudgetId ?? '');
  const itemPending = createItemMutation.isPending || updateItemMutation.isPending;

  async function handleCreateBudget(event: React.SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    try {
      const budget = await createBudgetMutation.mutateAsync(budgetName.trim());
      setBudgetName('');
      if (isBudgetAdmin && admin) setSelectedUserId(admin.id);
      setSelectedBudgetId(budget.id);
      toast.success(strings.budgetCreated);
    } catch {
      toast.error(strings.saveError);
    }
  }

  async function handleBudgetNameSubmit(event: React.SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!selectedBudget) return;
    try {
      await updateBudgetNameMutation.mutateAsync({
        budgetId: selectedBudget.id,
        name: editedBudgetName.trim(),
      });
      setEditingBudgetName(false);
      toast.success(strings.budgetUpdated);
    } catch {
      toast.error(strings.saveError);
    }
  }

  async function handleDeleteBudget(): Promise<void> {
    if (!selectedBudget) return;
    try {
      await deleteBudgetMutation.mutateAsync(selectedBudget.id);
      setSelectedBudgetId(null);
      setEditingBudgetName(false);
      toast.success(strings.budgetDeleted);
    } catch {
      toast.error(strings.saveError);
    }
  }

  async function handleItemSubmit(data: CreateBudgetItemData): Promise<void> {
    if (!effectiveBudgetId) return;
    try {
      if (editingItem) {
        await updateItemMutation.mutateAsync({ itemId: editingItem.id, data });
        setEditingItem(null);
        toast.success(strings.itemUpdated);
      } else {
        await createItemMutation.mutateAsync(data);
        toast.success(strings.itemCreated);
      }
    } catch {
      toast.error(strings.saveError);
    }
  }

  async function removeItem(itemId: string): Promise<void> {
    try {
      await deleteItemMutation.mutateAsync(itemId);
      if (editingItem?.id === itemId) setEditingItem(null);
      toast.success(strings.itemDeleted);
    } catch {
      toast.error(strings.saveError);
    }
  }

  return (
    <div lang={language === 'pt' ? 'pt-BR' : 'en'} className="min-h-screen w-full overflow-x-clip bg-background">
      <AppHeader activePage="budgets" />

      <main className="container mx-auto grid gap-6 px-4 py-6 sm:py-8">
        <section className="rounded-xl border bg-card p-4 shadow-sm sm:p-6">
          <div className="mb-4 flex items-center gap-3">
            <span className="rounded-lg bg-primary/10 p-2 text-primary">
              <Wallet className="h-5 w-5" />
            </span>
            <h2 className="text-lg font-semibold">{strings.newBudget}</h2>
          </div>
          <form
            onSubmit={(event) => {
              void handleCreateBudget(event);
            }}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <label className="grid flex-1 gap-1.5 text-sm font-medium">
              {strings.budgetName}
              <Input
                value={budgetName}
                onChange={(event) => {
                  setBudgetName(event.target.value);
                }}
                maxLength={200}
                required
              />
            </label>
            <Button type="submit" disabled={createBudgetMutation.isPending}>
              {createBudgetMutation.isPending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Plus className="mr-2 h-4 w-4" />
              )}
              {createBudgetMutation.isPending ? strings.creating : strings.createBudget}
            </Button>
          </form>
        </section>

        {isBudgetAdmin && (
          <section className="rounded-xl border bg-card p-4 shadow-sm sm:p-6">
            <h2 className="mb-4 text-lg font-semibold">{strings.usersWithBudgets}</h2>
            {usersLoading && (
              <p role="status" className="text-sm text-muted-foreground">
                {strings.loading}
              </p>
            )}
            {usersError && (
              <div className="flex flex-wrap items-center gap-3 text-sm text-destructive">
                <span>{strings.loadError}</span>
                <Button variant="outline" size="sm" onClick={() => { void refetchUsers(); }}>
                  {strings.retry}
                </Button>
              </div>
            )}
            {!usersLoading && !usersError && budgetUsers.length === 0 && (
              <p className="text-sm text-muted-foreground">{strings.noUsersWithBudgets}</p>
            )}
            {budgetUsers.length > 0 && (
              <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {budgetUsers.map((user) => (
                  <li key={user.id}>
                    <button
                      type="button"
                      aria-pressed={effectiveUserId === user.id}
                      onClick={() => {
                        setSelectedUserId(user.id);
                        setSelectedBudgetId(user.budgets[0]?.id ?? null);
                        setEditingItem(null);
                        setEditingBudgetName(false);
                      }}
                      className={`flex w-full items-center justify-between gap-3 rounded-lg border p-3 text-left transition-colors hover:bg-accent ${
                        effectiveUserId === user.id ? 'border-primary bg-accent' : ''
                      }`}
                    >
                      <span className="font-medium">{user.username}</span>
                      <span className="text-sm text-muted-foreground">{user.budgets.length}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <section className="rounded-xl border bg-card p-4 shadow-sm sm:p-6">
          <h2 className="mb-4 text-lg font-semibold">
            {isBudgetAdmin ? `${selectedUser?.username ?? ''} — ${strings.budgets}` : strings.yourBudgets}
          </h2>
          {(isBudgetAdmin ? usersLoading : isLoading) && (
            <p role="status" className="text-sm text-muted-foreground">
              {strings.loading}
            </p>
          )}
          {(isBudgetAdmin ? usersError : isError) && (
            <div className="flex flex-wrap items-center gap-3 text-sm text-destructive">
              <span>{strings.loadError}</span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void (isBudgetAdmin ? refetchUsers() : refetch());
                }}
              >
                {strings.retry}
              </Button>
            </div>
          )}
          {!(isBudgetAdmin ? usersLoading : isLoading) &&
            !(isBudgetAdmin ? usersError : isError) &&
            visibleBudgets.length === 0 && (
              <p className="text-sm text-muted-foreground">{strings.noBudgets}</p>
            )}
          {visibleBudgets.length > 0 && (
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {visibleBudgets.map((budget) => (
                <li key={budget.id}>
                  <button
                    type="button"
                    aria-pressed={effectiveBudgetId === budget.id}
                    onClick={() => {
                      setSelectedBudgetId(budget.id);
                      setEditingItem(null);
                      setEditingBudgetName(false);
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-lg border p-3 text-left transition-colors hover:bg-accent ${
                      effectiveBudgetId === budget.id ? 'border-primary bg-accent' : ''
                    }`}
                  >
                    <span>
                      <span className="block font-medium">{budget.name}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {formatDateOnly(budget.createdAt.slice(0, 10), language, { dateStyle: 'medium' })}
                      </span>
                    </span>
                    <span className="text-sm text-primary">{strings.open}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {selectedBudget && (
          <BudgetDetailPanel
            language={language}
            selectedBudget={selectedBudget}
            budgetDetails={budgetDetails}
            itemsLoading={itemsLoading}
            itemsError={itemsError}
            editingBudgetName={editingBudgetName}
            editedBudgetName={editedBudgetName}
            editingItem={editingItem}
            isUpdatingBudgetName={updateBudgetNameMutation.isPending}
            isDeletingBudget={deleteBudgetMutation.isPending}
            isSavingItem={itemPending}
            isDeletingItem={deleteItemMutation.isPending}
            onStartEditBudgetName={() => {
              setEditedBudgetName(selectedBudget.name);
              setEditingBudgetName(true);
            }}
            onEditedBudgetNameChange={setEditedBudgetName}
            onSubmitBudgetName={(event) => {
              void handleBudgetNameSubmit(event);
            }}
            onCancelEditBudgetName={() => {
              setEditingBudgetName(false);
            }}
            onDeleteBudget={() => {
              void handleDeleteBudget();
            }}
            onSelectEditItem={setEditingItem}
            onSubmitItem={handleItemSubmit}
            onDeleteItem={(itemId) => {
              void removeItem(itemId);
            }}
          />
        )}
      </main>
    </div>
  );
}
