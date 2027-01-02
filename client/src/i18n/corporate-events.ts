import type { AppLanguage } from './language';
import type { CorporateEventType } from '../types/corporate-event';

export interface CorporateEventsCopy {
  headerAction: string;
  bannerTitle: (count: number) => string;
  bannerRunning: string;
  bannerHighSeverityPillTitle: string;
  reviewSuggestions: string;
  checkNow: string;
  checking: string;
  runHistory: string;
  checkStartedToast: string;
  dialogTitle: string;
  dialogDescription: string;
  filteredByTicker: (ticker: string) => string;
  showAllTickers: string;
  tabs: {
    pending: string;
    approved: string;
    dismissed: string;
  };
  emptyTab: {
    pending: string;
    approved: string;
    dismissed: string;
  };
  eventTypes: Record<CorporateEventType, string>;
  eventDateLabel: string;
  sourceLabel: string;
  confidenceLabel: string;
  openSource: string;
  updatesCountBadge: (count: number) => string;
  updatesSectionTitle: string;
  latestUpdateBadge: string;
  showEarlierUpdates: (count: number) => string;
  hideEarlierUpdates: string;
  duplicateOrderWarning: (summary: string) => string;
  missingBonusCostNotice: string;
  archivedNotice: string;
  actionCallout: {
    labels: {
      HIGH: string;
      MEDIUM: string;
      LOW: string;
    };
    fallbacks: {
      mutationAction: (parts: string[]) => string;
      mutationOrderSplit: string;
      mutationOrderBonus: string;
      mutationOrderBonusMissingCost: string;
      mutationTargets: string;
      mutationRename: (newTicker: string) => string;
      alreadyApplied: string;
      highOpaDelisting: string;
      highTermsCheck: string;
      highRisk: string;
      mediumVoting: string;
      mediumSubscription: string;
      mediumGeneric: string;
      lowMonitoring: string;
    };
  };
  stockChange: {
    topicTitle: string;
    labels: {
      LIKELY: string;
      POSSIBLE: string;
      UNLIKELY: string;
    };
    fallbacks: {
      renameTicker: (newTicker: string) => string;
      split: string;
      bonus: string;
      tickerChange: string;
      opaDelisting: string;
      spinOff: string;
      amortization: string;
      likelyGeneric: string;
      possibleSubscription: string;
      possibleGeneric: string;
      unlikelyGeneric: string;
    };
  };
  controls: {
    applyOrder: string;
    orderType: string;
    splitFactor: string;
    bonusQuantity: string;
    bonusUnitCost: string;
    orderDate: string;
    adjustTargets: string;
    targetFactor: string;
    renameTicker: string;
    newTicker: string;
    addComment: string;
    commentLabel: string;
  };
  preview: {
    title: string;
    field: string;
    before: string;
    after: string;
    ticker: string;
    quantity: string;
    averagePrice: string;
    targetBuyPrice: string;
    targetSellPrice: string;
    targetBuyQuantity: string;
    targetSellQuantity: string;
    noMutationNote: string;
  };
  actions: {
    approveAndApply: string;
    applying: string;
    dismiss: string;
    reopen: string;
  };
  appliedSummary: {
    title: string;
    orderCreated: string;
    targetsScaled: string;
    tickerRenamed: string;
    commentSaved: string;
    commentOnly: string;
  };
  toasts: {
    approved: (ticker: string) => string;
    dismissed: string;
    reopened: string;
    monitoringUpdated: (enabled: boolean) => string;
  };
  runLogs: {
    title: string;
    description: string;
    empty: string;
    triggerScheduled: string;
    triggerManual: string;
    triggerTelegram: string;
    tickersChecked: string;
    rawEvents: string;
    newAlerts: string;
    aiModel: string;
    telegramSent: string;
    limitations: string;
    sourceCol: string;
    statusCol: string;
    fetchedCol: string;
    matchedCol: string;
    durationCol: string;
    notesCol: string;
  };
  monitoring: {
    sectionLabel: string;
    autoOwned: string;
    autoPlannedBuy: string;
    followToggle: string;
    followHelper: string;
    pendingAlertsPill: (count: number) => string;
    rowBadgeTitle: (count: number) => string;
  };
}

export const corporateEventsCopy: Record<AppLanguage, CorporateEventsCopy> = {
  en: {
    headerAction: 'Corporate Events',
    bannerTitle: (count) =>
      count === 1
        ? '1 pending corporate event awaiting review'
        : `${String(count)} pending corporate events awaiting review`,
    bannerRunning: 'Checking corporate events across Yahoo Finance, B3, CVM, and Fundos.NET…',
    bannerHighSeverityPillTitle: 'Includes an event requiring action or serious attention',
    reviewSuggestions: 'Review Suggestions',
    checkNow: 'Check Now',
    checking: 'Checking…',
    runHistory: 'Run History',
    checkStartedToast: 'Corporate events check started.',
    dialogTitle: 'Corporate Events & Approval Suggestions',
    dialogDescription:
      'Review detected splits, reverse splits, bonuses, mergers/incorporations, ticker changes, and high-impact votes or material facts. All selected adjustments apply atomically.',
    filteredByTicker: (ticker) => `Filtered by ${ticker}`,
    showAllTickers: 'Show all tickers',
    tabs: {
      pending: 'Pending',
      approved: 'Approved',
      dismissed: 'Dismissed',
    },
    emptyTab: {
      pending: 'No pending corporate event alerts right now.',
      approved: 'No approved corporate events yet.',
      dismissed: 'No dismissed corporate events.',
    },
    eventTypes: {
      SPLIT: 'Split',
      REVERSE_SPLIT: 'Reverse Split',
      BONUS: 'Bonus',
      INCORPORATION: 'Incorporation',
      TICKER_CHANGE: 'Ticker Change',
      VOTING: 'Assembly / Voting',
      MATERIAL_FACT: 'Material Fact',
      SUBSCRIPTION: 'Subscription',
      SPIN_OFF: 'Spin-off',
      OPA_DELISTING: 'OPA / Delisting',
      AMORTIZATION: 'Amortization',
      OTHER: 'Other Event',
    },
    eventDateLabel: 'Event date',
    sourceLabel: 'Source',
    confidenceLabel: 'Confidence',
    openSource: 'Open source',
    updatesCountBadge: (count) => `${String(count)} updates`,
    updatesSectionTitle: 'Event updates',
    latestUpdateBadge: 'Latest',
    showEarlierUpdates: (count) =>
      count === 1 ? 'Show 1 earlier update' : `Show ${String(count)} earlier updates`,
    hideEarlierUpdates: 'Show fewer updates',
    duplicateOrderWarning: (summary) =>
      `A matching order already exists within ±5 days (${summary}). Order creation was unchecked by default to avoid duplicates.`,
    missingBonusCostNotice:
      'IRPF attributed unit cost (> 0) is required to create a BONUS order. Enter the unit cost below or uncheck order creation to approve comment-only.',
    archivedNotice: 'This investment is archived and cannot be mutated via event approval.',
    actionCallout: {
      labels: {
        HIGH: 'Action required / Serious alert',
        MEDIUM: 'Attention',
        LOW: 'Monitoring only',
      },
      fallbacks: {
        mutationAction: (parts) =>
          `Review and approve the suggested portfolio adjustments (${parts.join(', ')}).`,
        mutationOrderSplit: 'create SPLIT order',
        mutationOrderBonus: 'create BONUS order',
        mutationOrderBonusMissingCost: 'create BONUS order — fill IRPF attributed unit cost',
        mutationTargets: 'scale target prices & planned quantities',
        mutationRename: (newTicker) => `rename ticker to ${newTicker}`,
        alreadyApplied:
          'A similar order already exists within ±5 days — confirm it is already recorded before approving or dismissing.',
        highOpaDelisting:
          'OPA, delisting, or fund liquidation event — check deadlines, terms, and impact on your position.',
        highTermsCheck:
          'Verify official terms (factor, attributed cost, or new ticker) in the source document to update your portfolio.',
        highRisk:
          'High-risk event or important investor deadline — review the source document and evaluate your position.',
        mediumVoting:
          'Check the assembly/formal consultation agenda and date to decide whether to vote.',
        mediumSubscription:
          'Review deadline, emission price, and preference rights to decide whether to participate.',
        mediumGeneric:
          'Review the source document details to evaluate potential impacts on your thesis.',
        lowMonitoring:
          'No action required right now — monitoring only (save the comment if desired).',
      },
    },
    stockChange: {
      topicTitle: 'Stock change',
      labels: {
        LIKELY: 'Likely',
        POSSIBLE: 'Possible',
        UNLIKELY: 'Unlikely',
      },
      fallbacks: {
        renameTicker: (newTicker) =>
          `Ticker expected to change to ${newTicker} (confirm any share exchange ratio in the source document).`,
        split: 'Direct change to your share quantity and average price.',
        bonus: 'Additional shares credited with an average-price adjustment (IRPF attributed unit cost).',
        tickerChange: 'Trading ticker or share class is expected to change.',
        opaDelisting: 'Possible delisting, redemption, or end of trading for this stock/fund.',
        spinOff: 'Spin-off may distribute new shares/assets and adjust your average price.',
        amortization: 'Amortization returns capital and reduces the average cost of your position.',
        likelyGeneric:
          'This event is expected to change share quantity, average price, ticker, or share structure.',
        possibleSubscription:
          'New share/unit issuance may grant preference rights and cause dilution if you do not subscribe.',
        possibleGeneric:
          'Depends on approval and final terms — check the source document to confirm whether there will be a share exchange ratio, new ticker, or dilution, or only an internal reorganization with no impact on your shares.',
        unlikelyGeneric:
          'No indication of changes to your ticker, share quantity, or average price.',
      },
    },
    controls: {
      applyOrder: 'Create adjustment order',
      orderType: 'Order type',
      splitFactor: 'Split factor',
      bonusQuantity: 'Bonus quantity',
      bonusUnitCost: 'Attributed unit cost (R$)',
      orderDate: 'Order date',
      adjustTargets: 'Scale buy/sell target prices & planned quantities',
      targetFactor: 'Target scaling factor',
      renameTicker: 'Rename ticker in-place (preserves orders & comments)',
      newTicker: 'New ticker',
      addComment: 'Save ticker comment on approval',
      commentLabel: 'Comment text',
    },
    preview: {
      title: 'Before → After Preview',
      field: 'Field',
      before: 'Before',
      after: 'After',
      ticker: 'Ticker',
      quantity: 'Quantity',
      averagePrice: 'Average price',
      targetBuyPrice: 'Target buy price',
      targetSellPrice: 'Target sell price',
      targetBuyQuantity: 'Target buy qty',
      targetSellQuantity: 'Target sell qty',
      noMutationNote: 'No position, target, or ticker mutations selected (comment / record only).',
    },
    actions: {
      approveAndApply: 'Approve & Apply',
      applying: 'Applying…',
      dismiss: 'Dismiss',
      reopen: 'Reopen to Pending',
    },
    appliedSummary: {
      title: 'Applied changes',
      orderCreated: 'Order created',
      targetsScaled: 'Targets scaled',
      tickerRenamed: 'Ticker renamed',
      commentSaved: 'Comment recorded',
      commentOnly: 'Marked approved without portfolio mutation',
    },
    toasts: {
      approved: (ticker) => `Corporate event approved and applied to ${ticker}.`,
      dismissed: 'Corporate event dismissed.',
      reopened: 'Corporate event reopened to pending.',
      monitoringUpdated: (enabled) =>
        enabled
          ? 'Corporate events monitoring enabled for this watchlist ticker.'
          : 'Corporate events monitoring disabled for this watchlist ticker.',
    },
    runLogs: {
      title: 'Corporate Events Check History',
      description: 'Recent scheduled and manual checks across Yahoo Finance, B3, CVM IPE, and Fundos.NET.',
      empty: 'No corporate event checks have been executed yet.',
      triggerScheduled: 'Scheduled',
      triggerManual: 'Manual',
      triggerTelegram: 'Telegram',
      tickersChecked: 'Tickers',
      rawEvents: 'Raw events',
      newAlerts: 'New alerts',
      aiModel: 'AI',
      telegramSent: 'Telegram sent',
      limitations: 'Warnings & limitations',
      sourceCol: 'Source',
      statusCol: 'Status',
      fetchedCol: 'Fetched',
      matchedCol: 'Matched',
      durationCol: 'Duration',
      notesCol: 'Notes',
    },
    monitoring: {
      sectionLabel: 'Corporate Events Monitoring',
      autoOwned: 'Auto-monitored (active position)',
      autoPlannedBuy: 'Auto-monitored (planned buy)',
      followToggle: 'Follow corporate events',
      followHelper: 'Receive alerts for splits, bonuses, mergers/incorporations, and high-impact votes or changes even with 0 shares.',
      pendingAlertsPill: (count) =>
        count === 1 ? '1 pending event' : `${String(count)} pending events`,
      rowBadgeTitle: (count) =>
        count === 1 ? '1 pending corporate event — click to review' : `${String(count)} pending corporate events — click to review`,
    },
  },
  pt: {
    headerAction: 'Eventos Corporativos',
    bannerTitle: (count) =>
      count === 1
        ? '1 evento corporativo pendente de revisão'
        : `${String(count)} eventos corporativos pendentes de revisão`,
    bannerRunning: 'Verificando eventos corporativos no Yahoo Finance, B3, CVM e Fundos.NET…',
    bannerHighSeverityPillTitle: 'Inclui evento que exige ação ou atenção grave',
    reviewSuggestions: 'Revisar Sugestões',
    checkNow: 'Verificar Agora',
    checking: 'Verificando…',
    runHistory: 'Histórico de Execuções',
    checkStartedToast: 'Verificação de eventos corporativos iniciada.',
    dialogTitle: 'Eventos Corporativos e Sugestões de Aprovação',
    dialogDescription:
      'Revise desdobramentos, grupamentos, bonificações, fusões/incorporações, mudanças de ticker e votações ou fatos relevantes de alto impacto. Todos os ajustes selecionados são aplicados atomicamente.',
    filteredByTicker: (ticker) => `Filtrado por ${ticker}`,
    showAllTickers: 'Mostrar todos os ativos',
    tabs: {
      pending: 'Pendentes',
      approved: 'Aprovados',
      dismissed: 'Dispensados',
    },
    emptyTab: {
      pending: 'Nenhum evento corporativo pendente no momento.',
      approved: 'Nenhum evento corporativo aprovado ainda.',
      dismissed: 'Nenhum evento corporativo dispensado.',
    },
    eventTypes: {
      SPLIT: 'Desdobramento',
      REVERSE_SPLIT: 'Grupamento',
      BONUS: 'Bonificação',
      INCORPORATION: 'Incorporação',
      TICKER_CHANGE: 'Mudança de Ticker',
      VOTING: 'Assembleia / Votação',
      MATERIAL_FACT: 'Fato Relevante',
      SUBSCRIPTION: 'Subscrição',
      SPIN_OFF: 'Cisão',
      OPA_DELISTING: 'OPA / Deslistagem',
      AMORTIZATION: 'Amortização',
      OTHER: 'Outro Evento',
    },
    eventDateLabel: 'Data do evento',
    sourceLabel: 'Fonte',
    confidenceLabel: 'Confiança',
    openSource: 'Abrir fonte',
    updatesCountBadge: (count) => `${String(count)} atualizações`,
    updatesSectionTitle: 'Atualizações do evento',
    latestUpdateBadge: 'Mais recente',
    showEarlierUpdates: (count) =>
      count === 1 ? 'Ver 1 atualização anterior' : `Ver ${String(count)} atualizações anteriores`,
    hideEarlierUpdates: 'Mostrar menos',
    duplicateOrderWarning: (summary) =>
      `Já existe uma ordem semelhante em ±5 dias (${summary}). A criação da ordem foi desmarcada por padrão para evitar duplicidade.`,
    missingBonusCostNotice:
      'O custo atribuído IRPF (> 0) é obrigatório para lançar uma ordem de BONIFICAÇÃO. Preencha o custo unitário abaixo ou desmarque a ordem para aprovar apenas o comentário.',
    archivedNotice: 'Este investimento está arquivado e não pode ser alterado pela aprovação.',
    actionCallout: {
      labels: {
        HIGH: 'Ação necessária / Alerta grave',
        MEDIUM: 'Atenção',
        LOW: 'Apenas acompanhamento',
      },
      fallbacks: {
        mutationAction: (parts) =>
          `Revise e aprove os ajustes sugeridos na carteira (${parts.join(', ')}).`,
        mutationOrderSplit: 'criar ordem de SPLIT',
        mutationOrderBonus: 'criar ordem de BONIFICAÇÃO',
        mutationOrderBonusMissingCost: 'criar ordem de BONIFICAÇÃO — preencha o custo atribuído IRPF',
        mutationTargets: 'ajustar preços-alvo e quantidades planejadas',
        mutationRename: (newTicker) => `renomear ticker para ${newTicker}`,
        alreadyApplied:
          'Já existe uma ordem semelhante em ±5 dias — confirme se o ajuste já foi lançado antes de aprovar ou dispensar.',
        highOpaDelisting:
          'Evento de OPA, deslistagem ou liquidação — verifique prazos, condições e impacto na sua posição.',
        highTermsCheck:
          'Confira os termos oficiais (fator, custo atribuído ou novo ticker) no documento fonte para ajustar a carteira.',
        highRisk:
          'Evento de alto risco ou com prazo/decisão relevante — revise o documento fonte e avalie sua posição.',
        mediumVoting:
          'Confira a pauta e a data da assembleia/consulta formal para decidir se deseja votar.',
        mediumSubscription:
          'Verifique prazo, preço de emissão e direito de preferência para decidir se participa da subscrição.',
        mediumGeneric:
          'Verifique os detalhes no documento fonte para avaliar possíveis impactos na sua tese.',
        lowMonitoring:
          'Nenhuma ação necessária no momento — apenas acompanhamento (salve o comentário se desejar).',
      },
    },
    stockChange: {
      topicTitle: 'Mudança na ação',
      labels: {
        LIKELY: 'Provável',
        POSSIBLE: 'Possível',
        UNLIKELY: 'Improvável',
      },
      fallbacks: {
        renameTicker: (newTicker) =>
          `Alteração prevista do ticker para ${newTicker} (confira eventual relação de troca no documento fonte).`,
        split: 'Alteração direta na quantidade de ações e no preço médio.',
        bonus: 'Acréscimo na quantidade de ações com ajuste no preço médio (custo atribuído IRPF).',
        tickerChange: 'Alteração prevista do código de negociação (ticker) ou classe de ações.',
        opaDelisting: 'Possível deslistagem, resgate ou encerramento de negociação do ativo.',
        spinOff: 'Cisão pode distribuir novas ações/ativos na carteira e ajustar o custo médio.',
        amortization: 'Amortização restitui capital e reduz o preço médio da posição.',
        likelyGeneric:
          'Este evento tende a alterar quantidade de ações, preço médio, ticker ou estrutura acionária.',
        possibleSubscription:
          'Nova emissão pode gerar direito de preferência e diluição caso o investidor não subscreva.',
        possibleGeneric:
          'Depende de aprovação e dos termos finais — confira na fonte se haverá relação de troca, novo ticker ou diluição, ou apenas reorganização interna sem impacto nas suas ações.',
        unlikelyGeneric:
          'Não há indicação de alteração de ticker, quantidade ou preço médio das suas ações.',
      },
    },
    controls: {
      applyOrder: 'Criar ordem de ajuste',
      orderType: 'Tipo de ordem',
      splitFactor: 'Fator do split',
      bonusQuantity: 'Qtd. bonificada',
      bonusUnitCost: 'Custo atribuído (R$)',
      orderDate: 'Data da ordem',
      adjustTargets: 'Ajustar preços-alvo e quantidades planejadas',
      targetFactor: 'Fator de ajuste dos alvos',
      renameTicker: 'Renomear ticker (preserva ordens e comentários)',
      newTicker: 'Novo ticker',
      addComment: 'Salvar comentário no ativo ao aprovar',
      commentLabel: 'Texto do comentário',
    },
    preview: {
      title: 'Prévia Antes → Depois',
      field: 'Campo',
      before: 'Antes',
      after: 'Depois',
      ticker: 'Ticker',
      quantity: 'Quantidade',
      averagePrice: 'Preço médio',
      targetBuyPrice: 'Alvo de compra',
      targetSellPrice: 'Alvo de venda',
      targetBuyQuantity: 'Qtd. compra planejada',
      targetSellQuantity: 'Qtd. venda planejada',
      noMutationNote: 'Nenhuma alteração de posição, alvo ou ticker selecionada (apenas registro/comentário).',
    },
    actions: {
      approveAndApply: 'Aprovar e Aplicar',
      applying: 'Aplicando…',
      dismiss: 'Dispensar',
      reopen: 'Reabrir para Pendente',
    },
    appliedSummary: {
      title: 'Alterações aplicadas',
      orderCreated: 'Ordem criada',
      targetsScaled: 'Alvos ajustados',
      tickerRenamed: 'Ticker renomeado',
      commentSaved: 'Comentário salvo',
      commentOnly: 'Aprovado sem alteração na carteira',
    },
    toasts: {
      approved: (ticker) => `Evento corporativo aprovado e aplicado em ${ticker}.`,
      dismissed: 'Evento corporativo dispensado.',
      reopened: 'Evento corporativo reaberto para pendente.',
      monitoringUpdated: (enabled) =>
        enabled
          ? 'Monitoramento de eventos corporativos ativado para este ativo da watchlist.'
          : 'Monitoramento de eventos corporativos desativado para este ativo da watchlist.',
    },
    runLogs: {
      title: 'Histórico de Verificações de Eventos',
      description: 'Execuções agendadas e manuais no Yahoo Finance, B3, CVM IPE e Fundos.NET.',
      empty: 'Nenhuma verificação de eventos corporativos foi executada ainda.',
      triggerScheduled: 'Agendada',
      triggerManual: 'Manual',
      triggerTelegram: 'Telegram',
      tickersChecked: 'Ativos',
      rawEvents: 'Brutos',
      newAlerts: 'Novos alertas',
      aiModel: 'IA',
      telegramSent: 'Telegram enviado',
      limitations: 'Avisos e limitações',
      sourceCol: 'Fonte',
      statusCol: 'Status',
      fetchedCol: 'Buscados',
      matchedCol: 'Encontrados',
      durationCol: 'Duração',
      notesCol: 'Observações',
    },
    monitoring: {
      sectionLabel: 'Monitoramento de Eventos Corporativos',
      autoOwned: 'Monitorado automaticamente (posição ativa)',
      autoPlannedBuy: 'Monitorado automaticamente (compra planejada)',
      followToggle: 'Acompanhar eventos corporativos',
      followHelper: 'Receba alertas de splits, bonificações, fusões/incorporações e votações ou mudanças importantes mesmo com quantidade 0.',
      pendingAlertsPill: (count) =>
        count === 1 ? '1 evento pendente' : `${String(count)} eventos pendentes`,
      rowBadgeTitle: (count) =>
        count === 1 ? '1 evento corporativo pendente — clique para revisar' : `${String(count)} eventos corporativos pendentes — clique para revisar`,
    },
  },
};
