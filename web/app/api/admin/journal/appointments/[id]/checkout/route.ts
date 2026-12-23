import { NextRequest, NextResponse } from "next/server";
import { refreshDirectCardAfterJournalChange } from "@/lib/direct-journal-state";
import { requireJournalSection } from "@/lib/journal/require-journal-auth";
import { closeVisitFromKresco, getCheckoutContext, retryCheckoutAltegioMirror } from "@/lib/journal/checkout";
import { altegioMirrorWarning } from "@/lib/journal/altegio-mirror";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireJournalSection(req, "view");
  if (auth instanceof NextResponse) return auth;
  try {
    const catalogSearch = req.nextUrl.searchParams.get("catalogSearch") || undefined;
    const ctx = await getCheckoutContext(params.id, catalogSearch);
    return NextResponse.json({
      ok: true,
      appointment: ctx.appointment,
      accounts: ctx.accounts,
      storages: ctx.storages,
      catalogProducts: ctx.catalogProducts,
      clientDeposits: ctx.clientDeposits,
      altegioPaid: ctx.altegioPaid,
      altegioPayments: ctx.altegioPayments,
      alreadyPaid: ctx.alreadyPaid,
      mirrorPending: ctx.mirrorPending,
      checkout: ctx.appointment.checkout,
      usdRate: ctx.usdRate,
      usdRateSource: ctx.usdRateSource,
      eurRate: ctx.eurRate,
      eurRateSource: ctx.eurRateSource,
    });
  } catch (err) {
    console.error("[api/admin/journal/appointments/:id/checkout] GET error:", err);
    const message = err instanceof Error ? err.message : "Помилка каси";
    const status = /не знайдено|видалено/i.test(message) ? 404 : 500;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireJournalSection(req, "edit");
  if (auth instanceof NextResponse) return auth;
  try {
    const body = await req.json().catch(() => ({}));
    // Повтор дубля в Altegio для чека, який уже оплачено в Kresco.
    if (body.retryMirror === true) {
      const retryBy = auth.type === "user" && auth.userId ? auth.userId : auth.type === "superadmin" ? "superadmin" : null;
      const checkout = await retryCheckoutAltegioMirror(params.id, retryBy);
      await refreshDirectCardAfterJournalChange(params.id);
      return NextResponse.json({ ok: true, checkout, warning: altegioMirrorWarning(checkout) });
    }
    const services = Array.isArray(body.services)
      ? body.services.map((s: any) => ({
          lineId: s.lineId ? String(s.lineId) : undefined,
          serviceId: typeof s.serviceId === "string" ? s.serviceId : null,
          altegioServiceId: Number(s.altegioServiceId) || 0,
          title: typeof s.title === "string" ? s.title : undefined,
          amount: s.amount != null ? Number(s.amount) : 1,
          cost: Number(s.cost) || 0,
        }))
      : [];
    const goods = Array.isArray(body.goods)
      ? body.goods.map((g: any) => ({
          productId: String(g.productId || ""),
          storageId: String(g.storageId || ""),
          quantity: Number(g.quantity) || 0,
          salePrice: Number(g.salePrice) || 0,
          title: typeof g.title === "string" ? g.title : undefined,
        }))
      : [];
    const depositId =
      body.depositId != null && Number(body.depositId) > 0 ? Number(body.depositId) : null;
    const payments = Array.isArray(body.payments)
      ? body.payments
          .map((p: any) => ({
            accountId: Number(p.accountId) || 0,
            financeAccountId: typeof p.financeAccountId === "string" ? p.financeAccountId : null,
            amount: Number(p.amount) || 0,
            paymentKind:
              p.paymentKind === "deposit" || Number(p.depositId) > 0 || typeof p.depositAccountId === "string"
                ? ("deposit" as const)
                : ("account" as const),
            depositId:
              p.depositId != null && Number(p.depositId) > 0 ? Number(p.depositId) : null,
            depositAccountId: typeof p.depositAccountId === "string" ? p.depositAccountId : null,
            accountTitle: typeof p.accountTitle === "string" ? p.accountTitle : undefined,
            amountFx: p.amountFx != null ? Number(p.amountFx) : null,
            currencyCode: typeof p.currencyCode === "string" ? p.currencyCode : null,
            fxRate: p.fxRate != null ? Number(p.fxRate) : null,
          }))
          .filter(
            (p: { amount: number; accountId: number; financeAccountId: string | null; depositAccountId: string | null }) =>
              p.amount > 0 && (p.accountId > 0 || Boolean(p.financeAccountId) || Boolean(p.depositAccountId)),
          )
      : undefined;
    const createdBy =
      auth.type === "user" && auth.userId
        ? auth.userId
        : auth.type === "superadmin"
          ? "superadmin"
          : null;
    const checkout = await closeVisitFromKresco({
      appointmentId: params.id,
      services,
      goods,
      payments,
      accountId: Number(body.accountId) || 0,
      financeAccountId: typeof body.financeAccountId === "string" ? body.financeAccountId : null,
      accountTitle: typeof body.accountTitle === "string" ? body.accountTitle : undefined,
      depositId,
      comment: typeof body.comment === "string" ? body.comment : undefined,
      createdBy,
    });
    await refreshDirectCardAfterJournalChange(params.id);
    return NextResponse.json({ ok: true, checkout, warning: altegioMirrorWarning(checkout) });
  } catch (err) {
    console.error("[api/admin/journal/appointments/:id/checkout] POST error:", err);
    const message = err instanceof Error ? err.message : "Помилка закриття візиту";
    const status = /вкажіть|оберіть|немає|не знайдено|більше 0|депозит|завдатк|без id|вимкнено|недостатньо|заблоковано|дорівнювати|розбит|платеж/i.test(
      message,
    )
      ? 400
      : 500;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}
