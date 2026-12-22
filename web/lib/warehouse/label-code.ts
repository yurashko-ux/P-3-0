// QR-код товару: коротке посилання https://p-3-0.vercel.app/w/<номер товару>.
// Камера телефона відкриває картку товару, сканер-клавіатура вводить цей текст у поле.
// Модуль без серверних залежностей — використовується і на клієнті (поле пошуку/скану), і на сервері.

/** Домен у QR — завжди прод, щоб етикетка, надрукована з localhost чи preview, працювала й далі. */
export const LABEL_BASE_URL = "https://p-3-0.vercel.app";

export function productLabelUrl(sku: number): string {
  return `${LABEL_BASE_URL}/w/${sku}`;
}

/**
 * Сканер працює як клавіатура й друкує символи за увімкненою розкладкою.
 * На українській (чи російській) розкладці латиниця з QR приходить кирилицею:
 * `https://p-3-0.vercel.app/w/123` → `реезыЖ..з-3-0юмуксуд.фззю.ц.123`.
 * Повертаємо кожну кириличну літеру на латинську клавішу, на якій вона стоїть (ЙЦУКЕН → QWERTY).
 */
const CYRILLIC_KEY_TO_LATIN: Record<string, string> = {
  й: "q", ц: "w", у: "e", к: "r", е: "t", н: "y", г: "u", ш: "i", щ: "o", з: "p", х: "[", ї: "]", ъ: "]",
  ф: "a", і: "s", ы: "s", в: "d", а: "f", п: "g", р: "h", о: "j", л: "k", д: "l", ж: ";", є: "'", э: "'",
  я: "z", ч: "x", с: "c", м: "v", и: "b", т: "n", ь: "m", б: ",", ю: ".", ё: "`", ґ: "`",
};

/** Shift + клавіша на ЙЦУКЕН: велика кирилична літера на місці розділового знака. */
const CYRILLIC_SHIFT_TO_LATIN: Record<string, string> = {
  Ж: ":", Є: '"', Э: '"', Б: "<", Ю: ">", Х: "{", Ї: "}", Ъ: "}",
};

/** Розділові знаки, які на ЙЦУКЕН стоять на інших клавішах, ніж у латиниці. */
const CYRILLIC_LAYOUT_PUNCT: Record<string, string> = {
  ".": "/", // клавіша «/» на ЙЦУКЕН друкує крапку (латинська «.» — це «ю»)
  ",": "?", // Shift + «/»
  "№": "#",
};

function looksLikeCyrillicLayout(raw: string): boolean {
  return /[а-яіїєґё]/i.test(raw);
}

/** Перетворює текст, набраний сканером на кириличній розкладці, у латиницю. */
export function cyrillicLayoutToLatin(raw: string): string {
  let out = "";
  for (const ch of raw) {
    const shifted = CYRILLIC_SHIFT_TO_LATIN[ch];
    if (shifted) {
      out += shifted;
      continue;
    }
    const lower = ch.toLowerCase();
    const mapped = CYRILLIC_KEY_TO_LATIN[lower];
    if (mapped) {
      out += ch !== lower ? mapped.toUpperCase() : mapped;
      continue;
    }
    out += CYRILLIC_LAYOUT_PUNCT[ch] ?? ch;
  }
  return out;
}

export type ScannedCode =
  | { kind: "sku"; sku: number; raw: string }
  | { kind: "digits"; digits: string; raw: string }
  | { kind: "text"; text: string; raw: string };

/**
 * Розбір того, що прийшло зі сканера чи камери:
 * - посилання /w/<номер> (за будь-якої розкладки) → номер товару;
 * - самі цифри → можливий номер товару або штрихкод виробника (EAN);
 * - інше → звичайний текст пошуку.
 */
export function parseScannedCode(input: string): ScannedCode {
  const raw = String(input ?? "");
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "text", text: "", raw };

  const candidates = [trimmed];
  if (looksLikeCyrillicLayout(trimmed)) candidates.push(cyrillicLayoutToLatin(trimmed));

  for (const value of candidates) {
    // «/w/123» — шлях етикетки; крапка замість слеша — слід кириличної розкладки
    const m = value.match(/(?:^|[/.])w[/.](\d{1,12})\s*$/i);
    if (m && /vercel|p-3-0|^\/?w[/.]/i.test(value)) {
      const sku = Number(m[1]);
      if (Number.isSafeInteger(sku) && sku > 0) return { kind: "sku", sku, raw };
    }
  }

  if (/^\d{4,14}$/.test(trimmed)) return { kind: "digits", digits: trimmed, raw };
  return { kind: "text", text: trimmed, raw };
}

/**
 * Для полів пошуку: якщо в поле «вбили» скан етикетки — підставляємо номер товару,
 * інакше лишаємо текст як є.
 */
export function normalizeSearchInput(input: string): string {
  const parsed = parseScannedCode(input);
  if (parsed.kind === "sku") return String(parsed.sku);
  return input;
}
