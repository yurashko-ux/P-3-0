"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { JournalAppointmentForm, type JournalAppointmentDraft, type JournalMaster, type JournalService } from "./_components/JournalAppointmentForm";
import { JournalCheckoutModal } from "./_components/JournalCheckoutModal";
import { JournalDayGrid, clientLabelOf, type JournalGridAppointment } from "./_components/JournalDayGrid";
import { shiftYmd, useJournalDay } from "./_components/JournalDayContext";
import { JournalTopToolbar } from "./_components/JournalTopToolbar";

function kyivParts(iso: string) {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Kyiv",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "00";
  return {
    day: `${get("year")}-${get("month")}-${get("day")}`,
    hm: `${get("hour")}:${get("minute")}`,
    datetimeLocal: `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`,
  };
}

const WEEKDAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "нд"];

function mondayOf(ymd: string) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  const wd = dt.getUTCDay();
  const delta = wd === 0 ? -6 : 1 - wd;
  return shiftYmd(ymd, delta);
}

function MobileWeekBar({ day, onPick }: { day: string; onPick: (ymd: string) => void }) {
  const start = mondayOf(day);
  const days = Array.from({ length: 7 }, (_, i) => shiftYmd(start, i));
  return (
    <div className="md:hidden fixed inset-x-0 z-30 px-3 bottom-[calc(3.75rem+env(safe-area-inset-bottom))]">
      <div className="flex bg-[#2a2e33] rounded-2xl px-1 py-1">
        {days.map((ymd, i) => {
          const active = ymd === day;
          const weekend = i >= 5;
          const num = Number(ymd.slice(8, 10));
          return (
            <button
              key={ymd}
              type="button"
              className={`flex-1 flex flex-col items-center rounded-xl py-1 ${active ? "bg-[#f5c400] text-gray-900" : ""}`}
              onClick={() => onPick(ymd)}
            >
              <span
                className={`text-[10px] uppercase leading-none ${
                  active ? "text-gray-900" : weekend ? "text-[#ff8a7a]" : "text-white/75"
                }`}
              >
                {WEEKDAYS[i]}
              </span>
              <span
                className={`text-[16px] font-semibold leading-tight tabular-nums ${
                  active ? "text-gray-900" : weekend ? "text-[#ff8a7a]" : "text-white"
                }`}
              >
                {num}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function JournalDayPage() {
  const { day, setDay, viewMode, setSidebarActions } = useJournalDay();
  const [appointments, setAppointments] = useState<JournalGridAppointment[]>([]);
  /** Сірі заявки з WhatsApp-бота (не записи) */
  const [requests, setRequests] = useState<JournalGridAppointment[]>([]);
  const [masters, setMasters] = useState<JournalMaster[]>([]);
  const [staff, setStaff] = useState<JournalMaster[]>([]);
  const [services, setServices] = useState<JournalService[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [draft, setDraft] = useState<JournalAppointmentDraft | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [checkoutId, setCheckoutId] = useState<string | null>(null);
  const openedFromUrl = useRef(false);
  const pendingClientRef = useRef<{
    id: string;
    label: string;
    phone?: string | null;
    instagram?: string | null;
    altegioClientId?: number | null;
    spent?: number | null;
    visits?: number | null;
  } | null>(null);

  const peekPendingClientFields = useCallback(() => {
    let pending = pendingClientRef.current;
    if (!pending?.id) {
      try {
        const raw = sessionStorage.getItem("journal:pendingClient");
        if (raw) {
          const parsed = JSON.parse(raw) as {
            id?: string;
            label?: string;
            phone?: string | null;
            instagram?: string | null;
            altegioClientId?: number | null;
            spent?: number | null;
            visits?: number | null;
          };
          if (parsed?.id) {
            pending = {
              id: parsed.id,
              label: parsed.label || parsed.id,
              phone: parsed.phone,
              instagram: parsed.instagram,
              altegioClientId: parsed.altegioClientId,
              spent: parsed.spent,
              visits: parsed.visits,
            };
            pendingClientRef.current = pending;
          }
        }
      } catch {
        // ignore
      }
    }
    if (!pending?.id) return {};
    return {
      directClientId: pending.id,
      clientLabel: pending.label,
      clientPhone: pending.phone ?? null,
      clientInstagram: pending.instagram ?? null,
      clientSpent: pending.spent ?? null,
      clientVisits: pending.visits ?? null,
      altegioClientId: pending.altegioClientId ?? null,
    };
  }, []);

  const clearPendingClient = useCallback(() => {
    pendingClientRef.current = null;
    try {
      sessionStorage.removeItem("journal:pendingClient");
    } catch {
      // ignore
    }
  }, []);

  const load = useCallback(async (ymd: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/journal/appointments?day=${ymd}`, { credentials: "include" });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Помилка журналу");
      setAppointments(json.appointments || []);
      setRequests(json.requests || []);
      setMasters(json.masters || []);
      setStaff(json.staff || json.masters || []);
      setServices(json.services || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Помилка");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(day);
  }, [day, load]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(t);
  }, [notice]);

  const syncFromAltegio = useCallback(async () => {
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/journal/sync", { method: "POST", credentials: "include" });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Помилка синхронізації");
      const n = json.result?.upserted ?? json.result?.count ?? 0;
      setNotice(`Підтягнуто з Altegio: ${n} записів (${json.result?.startDate}…${json.result?.endDate})`);
      await load(day);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Помилка синхронізації");
    } finally {
      setSyncing(false);
    }
  }, [day, load]);

  const openBookForm = useCallback(() => {
    setDraft({ ...peekPendingClientFields() });
    setFormOpen(true);
  }, [peekPendingClientFields]);

  useEffect(() => {
    setSidebarActions({
      onBook: openBookForm,
      onSync: () => {
        void syncFromAltegio();
      },
      syncing,
    });
    return () => setSidebarActions({});
  }, [setSidebarActions, openBookForm, syncFromAltegio, syncing]);

  const openNew = (masterId: string, datetimeLocal: string) => {
    setDraft({
      masterId,
      datetime: datetimeLocal,
      ...peekPendingClientFields(),
    });
    setFormOpen(true);
  };

  /** Сіра заявка бота → форма запису з даними заявки і кнопкою «Підтвердити» */
  const openRequest = async (row: JournalGridAppointment) => {
    if (!row.requestId) return;
    setError(null);
    setNotice("Відкриваю заявку…");
    try {
      const res = await fetch(`/api/admin/journal/booking-requests/${row.requestId}`, {
        method: "POST",
        credentials: "include",
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Не вдалося відкрити заявку");
      const r = json.request;
      const c = json.client;
      setDraft({
        bookingRequestId: r.id,
        bookingRequestLabel: `Заявка #${r.botRequestId}: ${r.service}, ${r.kyivDay.slice(8, 10)}.${r.kyivDay.slice(5, 7)} о ${r.time}`,
        directClientId: c.id,
        clientLabel: c.label,
        clientPhone: c.phone,
        clientInstagram: c.instagram,
        clientSpent: c.spent,
        clientVisits: c.visits,
        altegioClientId: c.altegioClientId,
        masterId: String(r.altegioStaffId),
        datetime: `${r.kyivDay}T${r.time}`,
        seanceLength: r.seanceLength,
        comment: r.comment,
        attendance: 0,
        serviceIds: [],
      });
      setNotice(null);
      setFormOpen(true);
    } catch (err) {
      setNotice(null);
      setError(err instanceof Error ? err.message : "Помилка заявки");
      void load(day);
    }
  };

  const openExisting = async (row: JournalGridAppointment) => {
    if (row.status === "request") {
      void openRequest(row);
      return;
    }
    const p = kyivParts(row.datetime);
    // Швидкий чернетка з сітки, далі дотягуємо повну картку
    setDraft({
      id: row.id,
      directClientId: row.directClient?.id || undefined,
      clientLabel: clientLabelOf(row),
      clientPhone: row.clientPhone || row.directClient?.phone || null,
      clientInstagram: row.directClient?.instagramUsername || null,
      clientSpent: row.directClient?.spent ?? null,
      clientVisits: row.directClient?.visits ?? null,
      clientLastVisitAt: row.directClient?.lastVisitAt
        ? new Date(row.directClient.lastVisitAt).toISOString()
        : null,
      altegioRecordId: row.altegioRecordId ?? null,
      masterId: row.altegioStaffId ? String(row.altegioStaffId) : row.masterId || undefined,
      datetime: p.datetimeLocal,
      seanceLength: row.seanceLength,
      comment: row.comment || "",
      attendance: row.attendance ?? 0,
      serviceIds: row.lines.map((l) => l.serviceId).filter(Boolean) as string[],
      checkoutStatus: row.checkout?.status || null,
      paidAmount: row.checkout?.paidAmount ?? null,
      totalServices: row.checkout?.totalServices ?? null,
    });
    setFormOpen(true);
    try {
      const res = await fetch(`/api/admin/journal/appointments/${row.id}`, { credentials: "include" });
      const json = await res.json();
      if (!res.ok || !json.ok || !json.appointment) return;
      const a = json.appointment;
      const ap = kyivParts(a.datetime);
      const primary =
        (a.participants || []).find((x: { isPrimary?: boolean }) => x.isPrimary) ||
        (a.participants || [])[0];
      setDraft({
        id: a.id,
        directClientId: a.directClientId || a.directClient?.id || undefined,
        clientLabel:
          a.clientName ||
          [a.directClient?.lastName, a.directClient?.firstName].filter(Boolean).join(" ") ||
          a.directClient?.instagramUsername ||
          clientLabelOf(row),
        clientPhone: a.clientPhone || a.directClient?.phone || null,
        clientInstagram: a.directClient?.instagramUsername || row.directClient?.instagramUsername || null,
        clientSpent: a.directClient?.spent ?? null,
        clientVisits: a.directClient?.visits ?? null,
        clientLastVisitAt: a.directClient?.lastVisitAt
          ? new Date(a.directClient.lastVisitAt).toISOString()
          : null,
        altegioClientId: a.altegioClientId ?? a.directClient?.altegioClientId ?? null,
        altegioRecordId: a.altegioRecordId ?? null,
        masterId: a.altegioStaffId
          ? String(a.altegioStaffId)
          : primary?.altegioStaffId
            ? String(primary.altegioStaffId)
            : a.masterId || undefined,
        datetime: ap.datetimeLocal,
        seanceLength: a.seanceLength,
        comment: a.comment || "",
        attendance: a.attendance ?? 0,
        serviceIds: (a.lines || []).map((l: { serviceId?: string | null }) => l.serviceId).filter(Boolean),
        serviceLines: (a.lines || [])
          .filter((l: { serviceId?: string | null }) => l.serviceId)
          .map(
            (l: {
              id: string;
              serviceId: string;
              title?: string;
              amount?: number;
              cost?: number;
              firstCost?: number;
              discountPercent?: number;
              staffIdsJson?: string | null;
              service?: { durationSec?: number } | null;
            }) => {
              let staffIds: number[] = [];
              try {
                const parsed = l.staffIdsJson ? JSON.parse(l.staffIdsJson) : [];
                if (Array.isArray(parsed)) staffIds = parsed.map(Number).filter((id: number) => id > 0);
              } catch {
                staffIds = [];
              }
              if (staffIds.length === 0) {
                staffIds = (a.participants || [])
                  .map((x: { altegioStaffId: number }) => Number(x.altegioStaffId))
                  .filter((id: number) => id > 0);
                if (staffIds.length === 0 && a.altegioStaffId) staffIds = [Number(a.altegioStaffId)];
              }
              return {
                key: l.id,
                serviceId: l.serviceId,
                title: l.title,
                durationSec: l.service?.durationSec || 0,
                amount: Number(l.amount) || 1,
                firstCost: Number(l.firstCost) > 0 ? Number(l.firstCost) : Number(l.cost) || 0,
                cost: Number(l.cost) || 0,
                discountPercent: Number(l.discountPercent) || 0,
                staffIds,
              };
            },
          ),
        participantStaffIds: (a.participants || [])
          .map((x: { altegioStaffId: number }) => Number(x.altegioStaffId))
          .filter((id: number) => id > 0),
        participantLabels: (a.participants || []).map(
          (x: { altegioStaffId: number; staffName?: string | null; role?: string | null }) => ({
            altegioStaffId: Number(x.altegioStaffId),
            staffName: x.staffName || a.staffName || null,
            role: x.role || null,
          }),
        ),
        goods: (a.goodLines || []).map(
          (g: {
            id: string;
            productId: string;
            storageId: string;
            title: string;
            quantity: number;
            salePrice: number;
            altegioGoodId?: number | null;
            staffIdsJson?: string | null;
          }) => {
            let staffIds: number[] = [];
            try {
              const parsed = g.staffIdsJson ? JSON.parse(g.staffIdsJson) : [];
              if (Array.isArray(parsed)) staffIds = parsed.map(Number).filter((id: number) => id > 0);
            } catch {
              staffIds = [];
            }
            if (staffIds.length === 0) {
              staffIds = (a.participants || [])
                .map((x: { altegioStaffId: number }) => Number(x.altegioStaffId))
                .filter((id: number) => id > 0);
              if (staffIds.length === 0 && a.altegioStaffId) staffIds = [Number(a.altegioStaffId)];
            }
            return {
              key: g.id,
              productId: g.productId,
              storageId: g.storageId,
              title: g.title,
              quantity: g.quantity,
              salePrice: g.salePrice,
              altegioGoodId: g.altegioGoodId,
              staffIds,
              expanded: false,
            };
          },
        ),
        checkoutStatus: a.checkout?.status || null,
        paidAmount: a.checkout?.paidAmount ?? null,
        totalServices: a.checkout?.totalServices ?? null,
        checkoutKyivDay: a.checkout?.kyivDay || a.kyivDay || null,
        checkoutPayments: (a.checkout?.payments || []).map(
          (p: {
            id: string;
            accountId: number;
            accountTitle?: string | null;
            amount: number;
            paymentKind?: string;
          }) => ({
            id: p.id,
            accountId: Number(p.accountId) || 0,
            accountTitle: p.accountTitle || null,
            amount: Number(p.amount) || 0,
            paymentKind: p.paymentKind || "account",
          }),
        ),
        changeLogs: (a.changeLogs || []).map(
          (log: { id: string; at: string; action: string; summary: string; actor?: string | null }) => ({
            id: log.id,
            at: log.at,
            action: log.action,
            summary: log.summary,
            actor: log.actor,
          }),
        ),
      });
    } catch (err) {
      console.warn("[journal] Не вдалося дотягнути повну картку:", err);
    }
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("book") !== "1") return;
    openBookForm();
    params.delete("book");
    const q = params.toString();
    window.history.replaceState(null, "", q ? `${window.location.pathname}?${q}` : window.location.pathname);
  }, [openBookForm]);

  // Консультація з Direct: pendingClientId → підставити клієнта при відкритті картки запису
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pendingId = params.get("pendingClientId");
    if (!pendingId) {
      try {
        const raw = sessionStorage.getItem("journal:pendingClient");
        if (raw) {
          const parsed = JSON.parse(raw) as {
            id?: string;
            label?: string;
            phone?: string | null;
            instagram?: string | null;
            altegioClientId?: number | null;
            spent?: number | null;
            visits?: number | null;
          };
          if (parsed?.id) {
            pendingClientRef.current = {
              id: parsed.id,
              label: parsed.label || parsed.id,
              phone: parsed.phone,
              instagram: parsed.instagram,
              altegioClientId: parsed.altegioClientId,
              spent: parsed.spent,
              visits: parsed.visits,
            };
          }
        }
      } catch {
        // ignore
      }
      return;
    }

    params.delete("pendingClientId");
    const q = params.toString();
    window.history.replaceState(null, "", q ? `${window.location.pathname}?${q}` : window.location.pathname);

    void (async () => {
      let fromStorage: {
        id: string;
        label: string;
        phone?: string | null;
        instagram?: string | null;
        altegioClientId?: number | null;
        spent?: number | null;
        visits?: number | null;
      } | null = null;
      try {
        const raw = sessionStorage.getItem("journal:pendingClient");
        if (raw) {
          const parsed = JSON.parse(raw) as typeof fromStorage;
          if (parsed?.id === pendingId) fromStorage = parsed;
        }
      } catch {
        // ignore
      }

      if (fromStorage) {
        pendingClientRef.current = fromStorage;
        setNotice(`Клієнт «${fromStorage.label}» готовий — оберіть майстра і час для запису`);
        return;
      }

      try {
        const res = await fetch(`/api/admin/direct/clients/${encodeURIComponent(pendingId)}`, {
          credentials: "include",
        });
        const json = await res.json().catch(() => null);
        const c = json?.client;
        if (!res.ok || !json?.ok || !c?.id) return;
        const label =
          [c.lastName, c.firstName].filter(Boolean).join(" ").trim() ||
          c.instagramUsername ||
          c.id;
        pendingClientRef.current = {
          id: c.id,
          label,
          phone: c.phone || null,
          instagram: c.instagramUsername || null,
          altegioClientId: c.altegioClientId ?? null,
          spent: c.spent ?? null,
          visits: c.visits ?? null,
        };
        try {
          sessionStorage.setItem(
            "journal:pendingClient",
            JSON.stringify(pendingClientRef.current),
          );
        } catch {
          // ignore
        }
        setNotice(`Клієнт «${label}» готовий — оберіть майстра і час для запису`);
      } catch {
        // ignore
      }
    })();
  }, []);

  useEffect(() => {
    if (openedFromUrl.current) return;
    const params = new URLSearchParams(window.location.search);
    const appointmentId = params.get("appointment");
    const ymd = params.get("day");
    if (ymd && /^\d{4}-\d{2}-\d{2}$/.test(ymd)) setDay(ymd);
    if (!appointmentId) return;
    openedFromUrl.current = true;
    void (async () => {
      const res = await fetch(`/api/admin/journal/appointments/${appointmentId}`, { credentials: "include" });
      const json = await res.json().catch(() => null);
      const appointment = json?.appointment;
      if (!res.ok || !json?.ok || !appointment) return;
      if (appointment.kyivDay) setDay(appointment.kyivDay);
      await openExisting({
        id: appointment.id,
        datetime: appointment.datetime,
        seanceLength: appointment.seanceLength || 3600,
        attendance: appointment.attendance ?? null,
        comment: appointment.comment || "",
        status: appointment.status || "pending",
        syncError: appointment.syncError || null,
        masterId: appointment.masterId || null,
        altegioStaffId: appointment.altegioStaffId ?? null,
        altegioRecordId: appointment.altegioRecordId ?? null,
        staffName: appointment.staffName || null,
        clientName: appointment.clientName || null,
        clientPhone: appointment.clientPhone || null,
        lines: (appointment.lines || []).map((line: { serviceId?: string | null; title?: string; cost?: number }) => ({
          serviceId: line.serviceId || null,
          title: line.title || "",
          cost: line.cost ?? null,
        })),
        checkout: appointment.checkout
          ? {
              status: appointment.checkout.status,
              paidAmount: appointment.checkout.paidAmount,
              totalServices: appointment.checkout.totalServices,
            }
          : null,
        directClient: appointment.directClient || null,
      });
    })();
  }, [setDay]);

  return (
    <>
      <JournalTopToolbar />
      <main className="p-2 sm:p-3 pb-16 md:pb-3 space-y-2">
        {notice && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[70] alert alert-success shadow-lg text-sm py-2 px-4 max-w-md">
            {notice}
          </div>
        )}
        {error && <div className="alert alert-error text-sm py-2">{error}</div>}
        {loading && <p className="text-xs text-gray-500 px-1">Завантаження…</p>}

        {viewMode === "week" ? (
          <div className="bg-white border rounded-xl px-4 py-8 text-sm text-gray-600 text-center">
            Тижневий режим сітки — наступний крок. Поки користуйтесь переглядом «День».
          </div>
        ) : (
          <JournalDayGrid
            day={day}
            masters={masters}
            appointments={[...appointments, ...requests]}
            loading={loading}
            onEmptySlot={openNew}
            onAppointment={openExisting}
            onAttendanceChange={(appointmentId, attendance) => {
              setAppointments((prev) =>
                prev.map((a) => (a.id === appointmentId ? { ...a, attendance } : a)),
              );
            }}
          />
        )}

        {viewMode !== "week" ? <MobileWeekBar day={day} onPick={setDay} /> : null}

        <JournalAppointmentForm
          open={formOpen}
          onClose={() => setFormOpen(false)}
          onSaved={(warning) => {
            clearPendingClient();
            if (warning) setNotice(`Збережено в Kresco. ${warning}`);
            void load(day);
          }}
          masters={staff}
          services={services}
          draft={draft}
          onCheckout={(id) => setCheckoutId(id)}
        />

        <JournalCheckoutModal
          open={Boolean(checkoutId)}
          appointmentId={checkoutId}
          onClose={() => setCheckoutId(null)}
          onDone={(message) => {
            setCheckoutId(null);
            if (message) setNotice(message);
            void load(day);
          }}
        />
      </main>
    </>
  );
}
