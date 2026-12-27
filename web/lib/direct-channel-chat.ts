// web/lib/direct-channel-chat.ts
// Канали переписки Direct: Instagram (ManyChat) та Telegram (business).

export type DirectChatChannel = 'instagram' | 'telegram';

/** Системні вихідні з розсилки кампанії неактивної бази. */
export const TELEGRAM_CAMPAIGN_SOURCE = 'telegram_campaign';

export const DIRECT_MESSAGE_SOURCES_BY_CHANNEL: Record<DirectChatChannel, readonly string[]> = {
  instagram: ['manychat', 'instagram_graph', 'instagram_reaction', 'instagram_comment', 'facebook_comment', 'facebook_message', 'manual'],
  telegram: ['telegram', TELEGRAM_CAMPAIGN_SOURCE],
};

export function isSourceForChannel(source: string | null | undefined, channel: DirectChatChannel): boolean {
  const s = (source || 'manychat').trim().toLowerCase();
  if (channel === 'telegram') {
    return s === 'telegram' || s === TELEGRAM_CAMPAIGN_SOURCE;
  }
  // Instagram: усе, що не Telegram (у т.ч. порожній/legacy source, інший регістр)
  return s !== 'telegram' && s !== TELEGRAM_CAMPAIGN_SOURCE;
}

export function isTelegramCampaignSource(source: string | null | undefined): boolean {
  return (source || '').trim().toLowerCase() === TELEGRAM_CAMPAIGN_SOURCE;
}

/** Поля статусу переписки на DirectClient за каналом. */
export type ChannelChatStatusFieldMap = {
  statusId: 'chatStatusId' | 'telegramChatStatusId';
  setAt: 'chatStatusSetAt' | 'telegramChatStatusSetAt';
  checkedAt: 'chatStatusCheckedAt' | 'telegramChatStatusCheckedAt';
  anchorMessageId: 'chatStatusAnchorMessageId' | 'telegramChatStatusAnchorMessageId';
  anchorMessageReceivedAt: 'chatStatusAnchorMessageReceivedAt' | 'telegramChatStatusAnchorMessageReceivedAt';
  anchorSetAt: 'chatStatusAnchorSetAt' | 'telegramChatStatusAnchorSetAt';
};

export const CHANNEL_CHAT_STATUS_FIELDS: Record<DirectChatChannel, ChannelChatStatusFieldMap> = {
  instagram: {
    statusId: 'chatStatusId',
    setAt: 'chatStatusSetAt',
    checkedAt: 'chatStatusCheckedAt',
    anchorMessageId: 'chatStatusAnchorMessageId',
    anchorMessageReceivedAt: 'chatStatusAnchorMessageReceivedAt',
    anchorSetAt: 'chatStatusAnchorSetAt',
  },
  telegram: {
    statusId: 'telegramChatStatusId',
    setAt: 'telegramChatStatusSetAt',
    checkedAt: 'telegramChatStatusCheckedAt',
    anchorMessageId: 'telegramChatStatusAnchorMessageId',
    anchorMessageReceivedAt: 'telegramChatStatusAnchorMessageReceivedAt',
    anchorSetAt: 'telegramChatStatusAnchorSetAt',
  },
};

/**
 * Фільтр source для Prisma. Для Instagram — «не telegram» (NOT IN),
 * щоб ловити manychat / ручні / порожні / legacy значення.
 */
export function sourcesWhereClause(channel: DirectChatChannel) {
  if (channel === 'telegram') {
    return { source: { in: [...DIRECT_MESSAGE_SOURCES_BY_CHANNEL.telegram] } };
  }
  return {
    NOT: {
      source: { in: [...DIRECT_MESSAGE_SOURCES_BY_CHANNEL.telegram] },
    },
  };
}
