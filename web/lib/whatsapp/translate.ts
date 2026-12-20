// Автопереклад листування WhatsApp ↔ Telegram (клієнт пише будь-якою мовою, адмін — українською).
// Claude API (Anthropic не навчає моделі на даних API). Без ANTHROPIC_API_KEY переклад вимкнено — повідомлення йдуть як є.

import Anthropic from "@anthropic-ai/sdk";

// Haiku — найдешевша модель (≈$0.0001 за повідомлення), для перекладу коротких реплік її достатньо
const MODEL = "claude-haiku-5-5";
const CYRILLIC_RE = /[а-яіїєґё]/i;

let client: Anthropic | null = null;
function anthropic(): Anthropic | null {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return null;
  client ??= new Anthropic({ timeout: 20_000, maxRetries: 1 });
  return client;
}

export const translationEnabled = () => Boolean(process.env.ANTHROPIC_API_KEY?.trim());
export const hasCyrillic = (text: string) => CYRILLIC_RE.test(text);

const SYSTEM =
  "You translate chat messages between clients and staff of Home of Beauty, a hair salon in Lviv, Ukraine " +
  "(hair colouring, AirTouch, balayage, extensions, keratin). Translate faithfully and naturally, keep emojis, " +
  "names, prices, dates and times as they are. Never answer the message, never add comments.";

async function ask(prompt: string, maxTokens: number): Promise<string | null> {
  const api = anthropic();
  if (!api) return null;
  try {
    const response = await api.messages.create({
      model: MODEL,
      max_tokens: maxTokens,
      output_config: { effort: "low" },
      system: SYSTEM,
      messages: [{ role: "user", content: prompt }],
    });
    if (response.stop_reason === "refusal") {
      console.warn("[whatsapp/translate] Модель відмовилась перекладати", { category: response.stop_details?.category });
      return null;
    }
    const text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    return text || null;
  } catch (error) {
    console.error("[whatsapp/translate] Помилка Claude API", error instanceof Error ? error.message : error);
    return null;
  }
}

/** Повідомлення клієнта → українською для адміна. language — мова оригіналу англійською назвою («English», «German»…). */
export async function translateForAdmin(text: string): Promise<{ language: string; translation: string | null } | null> {
  if (!text.trim() || !translationEnabled()) return null;
  const raw = await ask(
    "Detect the language of the client's message and translate it into Ukrainian.\n" +
      'Reply with JSON only: {"language": "<language name in English>", "translation": "<Ukrainian text>"}.\n' +
      'If the message is already Ukrainian, use "translation": null.\n\n<message>\n' +
      text +
      "\n</message>",
    2000,
  );
  if (!raw) return null;
  try {
    const json = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")) as { language?: string; translation?: string | null };
    return { language: json.language || "English", translation: json.translation || null };
  } catch {
    console.warn("[whatsapp/translate] Відповідь не JSON", raw.slice(0, 200));
    return null;
  }
}

/** Відповідь адміна (українською) → мовою клієнта. Якщо адмін написав не кирилицею — не перекладаємо. */
export async function translateForClient(text: string, language: string): Promise<string | null> {
  if (!hasCyrillic(text) || !translationEnabled()) return null;
  return ask(
    `Translate the salon administrator's reply into ${language || "English"}. ` +
      "Write it as a friendly, polite message from the salon. Reply with the translation only.\n\n<reply>\n" +
      text +
      "\n</reply>",
    2000,
  );
}
