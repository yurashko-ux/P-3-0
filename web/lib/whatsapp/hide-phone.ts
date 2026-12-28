// Бот заявок WhatsApp є в майстра, а телефонів клієнтів майстер бачити не має (рішення власника, 28.12.2026).
// Тому жодне повідомлення, кнопка чи прихована дія бота не містить номера. Номер є лише в Kresco.

import { createHash } from "crypto";

export const HIDDEN_PHONE = "[номер приховано]";

/** Дата на кшталт 25.12.2026 (поруч із часом має 9+ цифр, але це не телефон). */
const DATE_RE = /(?:^|\D)(?:0?[1-9]|[12]\d|3[01])[./-](?:0?[1-9]|1[0-2])[./-]20\d{2}(?!\d)|(?:^|\D)20\d{2}-\d{2}-\d{2}(?!\d)/;

/** Ховає в тексті все, що схоже на телефон: 9+ цифр поспіль або через пробіли, дужки, крапки, дефіси. */
export function hidePhones(text: string): string {
  return text.replace(/\+?\(?\d(?:[\s().\-\u2010-\u2015/]*\d){8,}/g, (match) =>
    !match.startsWith("+") && DATE_RE.test(match) ? match : HIDDEN_PHONE,
  );
}

/** Ім'я клієнта для бота; без імені — короткий код, щоб розрізняти клієнтів, не показуючи номер. */
export function clientLabel(waId: string, name: string | null | undefined): string {
  const clean = hidePhones((name || "").trim());
  if (clean && clean !== HIDDEN_PHONE) return clean;
  return `Клієнт ${createHash("sha256").update(`wa-label:${waId}`).digest("hex").slice(0, 4).toUpperCase()}`;
}
