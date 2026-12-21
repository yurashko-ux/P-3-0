"use client";

// Вікно переписки з клієнтом у WhatsApp-боті (Офлайн ліди, Переписки).
// Історія з БД (whatsapp_messages), оновлення кожні 10 с; відповідь іде з номера бота з автоперекладом,
// лише в межах 24 годин від останнього повідомлення клієнта (правило WhatsApp).

import { useCallback, useEffect, useRef, useState } from "react";

type ChatMessage = {
  id: string;
  direction: "in" | "out";
  type: string | null;
  text: string | null;
  mediaId: string | null;
  sentBy: string | null;
  status: string | null;
  error: string | null;
  createdAt: string;
};

type ChatResponse = {
  ok: boolean;
  error?: string;
  name: string | null;
  messages: ChatMessage[];
  window: { open: boolean; lastIncomingAt: string | null };
};

const SALON_WHATSAPP_HINT = "Написати з WhatsApp салону";

function timeLabel(iso: string): string {
  return new Intl.DateTimeFormat("uk-UA", {
    timeZone: "Europe/Kyiv",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

function senderLabel(sentBy: string | null): string {
  if (!sentBy || sentBy === "bot") return "Бот";
  if (sentBy.startsWith("telegram:")) return `Telegram · ${sentBy.slice(9)}`;
  if (sentBy.startsWith("kresco:")) return `Kresco · ${sentBy.slice(7)}`;
  return sentBy;
}

function statusMark(status: string | null): string {
  if (status === "read") return "✓✓";
  if (status === "delivered") return "✓✓";
  if (status === "failed") return "⚠️";
  if (status === "sent") return "✓";
  return "";
}

/** Текст бота з «[список: …]» показуємо коротше: сам текст і варіанти окремим рядком. */
function splitListText(text: string): { body: string; options: string | null } {
  const m = text.match(/^([\s\S]*?)\s*\[список: ([\s\S]*)\]$/);
  return m ? { body: m[1], options: m[2] } : { body: text, options: null };
}

export function WhatsAppChatModal({
  waId,
  fallbackName,
  onClose,
  onSent,
}: {
  waId: string | null;
  fallbackName?: string | null;
  onClose: () => void;
  onSent?: () => void;
}) {
  const [data, setData] = useState<ChatResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const lastCount = useRef(0);

  const load = useCallback(async () => {
    if (!waId) return;
    try {
      const res = await fetch(`/api/admin/whatsapp/chats/${encodeURIComponent(waId)}`, { credentials: "include", cache: "no-store" });
      const json = (await res.json()) as ChatResponse;
      if (!res.ok || !json.ok) throw new Error(json.error || "Не вдалося завантажити переписку");
      setData(json);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Помилка");
    }
  }, [waId]);

  useEffect(() => {
    setData(null);
    setText("");
    setNotice(null);
    lastCount.current = 0;
    if (!waId) return;
    void load();
    const timer = window.setInterval(() => void load(), 10_000);
    return () => window.clearInterval(timer);
  }, [waId, load]);

  // Прокрутка донизу при нових повідомленнях
  useEffect(() => {
    const count = data?.messages.length ?? 0;
    if (count !== lastCount.current && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
      lastCount.current = count;
    }
  }, [data?.messages.length]);

  if (!waId) return null;

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/whatsapp/chats/${encodeURIComponent(waId)}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: body }),
      });
      const json = (await res.json()) as { ok: boolean; error?: string; translated?: boolean; language?: string; sent?: string };
      if (!res.ok || !json.ok) throw new Error(json.error || "Не вдалося надіслати");
      setText("");
      setNotice(json.translated ? `Надіслано (${json.language}): ${json.sent}` : "Надіслано");
      await load();
      onSent?.();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Помилка");
    } finally {
      setSending(false);
    }
  };

  const name = data?.name || fallbackName || "Клієнт";
  const windowOpen = data?.window.open ?? false;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-2" onClick={onClose}>
      <div
        className="flex h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <span className="text-lg" aria-hidden>
            🟢
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold">{name}</div>
            <div className="text-[11px] text-gray-500">+{waId} · WhatsApp-бот</div>
          </div>
          <a
            href={`https://wa.me/${waId}`}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-outline btn-xs h-6 min-h-6 px-1.5 text-[10px]"
            title="Відкрити чат у WhatsApp салону"
          >
            {SALON_WHATSAPP_HINT}
          </a>
          <button type="button" className="btn btn-ghost btn-xs" onClick={onClose} aria-label="Закрити">
            ✕
          </button>
        </div>

        <div ref={listRef} className="flex-1 space-y-1.5 overflow-y-auto bg-[#efeae2] px-3 py-2">
          {error ? <div className="text-xs text-red-600">{error}</div> : null}
          {!data && !error ? <div className="text-xs text-gray-500">Завантаження…</div> : null}
          {data && data.messages.length === 0 ? <div className="text-xs text-gray-500">Повідомлень ще немає.</div> : null}
          {data?.messages.map((m) => {
            const mine = m.direction === "out";
            const { body, options } = splitListText(m.text || "");
            return (
              <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                <div
                  className={`max-w-[85%] rounded-lg px-2 py-1 text-[13px] leading-snug shadow-sm ${
                    mine ? "bg-[#d9fdd3]" : "bg-white"
                  }`}
                >
                  {mine ? <div className="mb-0.5 text-[10px] font-semibold text-emerald-700">{senderLabel(m.sentBy)}</div> : null}
                  {m.mediaId ? (
                    <a href={`/api/admin/whatsapp/media/${m.mediaId}`} target="_blank" rel="noopener noreferrer">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`/api/admin/whatsapp/media/${m.mediaId}`}
                        alt="Фото клієнта"
                        className="mb-1 max-h-60 rounded"
                        loading="lazy"
                      />
                    </a>
                  ) : null}
                  {body && !(m.mediaId && body === "[фото]") ? <div className="whitespace-pre-wrap break-words">{body}</div> : null}
                  {options ? <div className="mt-0.5 text-[11px] text-gray-500">Варіанти: {options}</div> : null}
                  <div className="mt-0.5 flex items-center justify-end gap-1 text-[10px] text-gray-500">
                    <span>{timeLabel(m.createdAt)}</span>
                    {mine ? (
                      <span className={m.status === "read" ? "text-sky-600" : ""} title={m.error || m.status || ""}>
                        {statusMark(m.status)}
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="border-t px-3 py-2">
          {notice ? <div className="mb-1 text-[11px] text-gray-600">{notice}</div> : null}
          {data && !windowOpen ? (
            <div className="text-[12px] text-amber-700">
              ⏰ Минуло понад 24 години від останнього повідомлення клієнта — WhatsApp не дозволяє писати з номера бота.
              Напишіть з WhatsApp салону (кнопка вгорі).
            </div>
          ) : (
            <div className="flex items-end gap-2">
              <textarea
                className="textarea textarea-bordered min-h-[2.5rem] flex-1 resize-none text-[13px] leading-snug"
                rows={2}
                placeholder="Відповідь клієнту (українську перекладемо мовою клієнта)"
                value={text}
                disabled={!data || sending}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
                }}
              />
              <button type="button" className="btn btn-primary btn-sm" disabled={!text.trim() || sending} onClick={() => void send()}>
                {sending ? "…" : "Надіслати"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
