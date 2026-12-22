// web/app/admin/direct/_components/DirectFooterTodayBar.tsx
// Підсумки «сьогодні» у футері таблиці Direct (журнал Kresco, день за Europe/Kyiv).
// Запит до API — при відкритті сторінки і при поверненні на вкладку, не частіше ніж раз на хвилину.

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { StateIcon } from "./StateIcon";
import { formatUAHExact } from "./direct-client-table-formatters";

type FooterToday = {
  day: string;
  createdCount: number;
  createdSum: number;
  visitsCount: number;
  visitsSum: number;
  consultationsCreated: number;
  consultationsPlanned: number;
};

const MIN_REFRESH_MS = 60_000;

export function DirectFooterTodayBar({ hideFinances = false }: { hideFinances?: boolean }) {
  const [data, setData] = useState<FooterToday | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastFetchRef = useRef(0);

  const load = useCallback(async (force = false) => {
    if (!force && Date.now() - lastFetchRef.current < MIN_REFRESH_MS) return;
    lastFetchRef.current = Date.now();
    try {
      const res = await fetch("/api/admin/direct/stats/footer-today", { cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        console.warn("[DirectFooterTodayBar] Помилка відповіді API:", res.status, json?.error);
        setError("Підсумки дня недоступні");
        return;
      }
      setData(json as FooterToday);
      setError(null);
    } catch (err) {
      console.error("[DirectFooterTodayBar] Не вдалося завантажити підсумки дня:", err);
      setError("Підсумки дня недоступні");
    }
  }, []);

  useEffect(() => {
    void load(true);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  if (error) return <span className="text-gray-500">{error}</span>;
  if (!data) return <span className="text-gray-500">Завантаження підсумків дня…</span>;

  const sum = (v: number) => (hideFinances ? null : <span className="text-gray-600">· {formatUAHExact(v)}</span>);
  const dayLabel = data.day.split("-").reverse().join(".");

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-0.5">
      <span className="font-semibold text-gray-700" title="День за Києвом; дані журналу Kresco">
        Сьогодні {dayLabel}
      </span>
      <span title="Платні записи (візити), створені сьогодні. Скасовані не рахуються.">
        📋 Створено записів: <b>{data.createdCount}</b> {sum(data.createdSum)}
      </span>
      <span title="Платні записи (візити) з датою візиту сьогодні. Скасовані й «не прийшов» не рахуються.">
        ⏳ Візитів сьогодні: <b>{data.visitsCount}</b> {sum(data.visitsSum)}
      </span>
      <span
        className="inline-flex items-center gap-1"
        title="Консультації: створено сьогодні / з датою консультації сьогодні"
      >
        <StateIcon state="consultation-booked" size={14} />
        Консультації: <b>{data.consultationsCreated}</b> / <b>{data.consultationsPlanned}</b>
      </span>
    </div>
  );
}
