"use client";

// Макети флаєрів для друкарні (змінний друк): на кожне офлайн-джерело — пара сторінок «лицьовий / зворотний»,
// на звороті QR саме цього джерела з номером у центрі. Відкривається з «Джерела» → «Макети для друку»:
// /print/flyers?ids=<id>,<id>… → ⌘P / Ctrl+P → «Зберегти як PDF», поля «Немає» → один PDF на всі джерела.
// Сторінка поза /admin, щоб без панелі розділів; дані — з API джерел (потрібна авторизація в Креско).

import { useEffect, useState } from "react";
import "./flyer.css";
import { BackSide, FrontSide } from "./flyer-sides";

type Source = { id: string; name: string; kind: string; qrNumber?: number | null; qrLink?: string | null };

const COPIES = 50;

export default function PrintFlyersPage() {
  const [sources, setSources] = useState<Source[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const ids = new URLSearchParams(window.location.search).get("ids")?.split(",").filter(Boolean) || [];
    void (async () => {
      try {
        const res = await fetch("/api/admin/direct/lead-sources", { cache: "no-store" });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; sources?: Source[]; error?: string } | null;
        if (!res.ok || !data?.ok) throw new Error(data?.error || `Помилка ${res.status}`);
        const offline = (data.sources || []).filter((s) => s.kind === "offline" && s.qrNumber);
        const picked = ids.length ? offline.filter((s) => ids.includes(s.id)) : offline;
        picked.sort((a, b) => (a.qrNumber || 0) - (b.qrNumber || 0));
        console.log("[print/flyers] Макети", picked.map((s) => s.qrNumber));
        setSources(picked);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, []);

  return (
    <div className="fl-root">
      {/* eslint-disable-next-line @next/next/no-page-custom-font */}
      <link
        rel="stylesheet"
        href="https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,400;0,500;1,400;1,500&family=Inter:wght@400;500;600&display=swap"
      />
      <div className="fl-toolbar">
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <b>Макети флаєрів для друкарні</b>
          {sources ? <span>{sources.length} QR · {sources.length * 2} сторінок</span> : null}
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!sources?.length}
            onClick={async () => {
              await document.fonts.ready;
              window.print();
            }}
          >
            Зберегти PDF
          </button>
        </div>
        {error ? <div style={{ color: "#c00", marginTop: 6 }}>{error}</div> : null}
        {sources && !sources.length ? <div style={{ marginTop: 6 }}>Немає офлайн-джерел з QR.</div> : null}
        {sources?.length ? (
          <>
            <ol>
              <li>«Зберегти PDF» → у вікні друку: Принтер «Зберегти як PDF», Поля «Немає», «Фонова графіка» увімкнена.</li>
              <li>
                Друкарні: формат DL 99×210 мм, з обрізом 105×216 мм, двосторонній, змінний друк — кожна пара сторінок по {COPIES} шт.:
                {" "}
                {sources.map((s) => `№${s.qrNumber} (стор. ${(sources.indexOf(s) * 2) + 1}–${(sources.indexOf(s) * 2) + 2})`).join(", ")}.
              </li>
            </ol>
          </>
        ) : null}
      </div>
      <div className="fl-pages">
        {(sources || []).map((s) => (
          <div className="fl-pair" key={s.id}>
            <div className="fl-pair-label">
              №{s.qrNumber} · {s.name}
            </div>
            <div className="fl-pair-sides">
              <FrontSide />
              <BackSide sourceId={s.id} qrNumber={s.qrNumber || 0} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
