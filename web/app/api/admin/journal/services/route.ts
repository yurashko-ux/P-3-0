import { NextRequest, NextResponse } from "next/server";
import { requireJournalSection } from "@/lib/journal/require-journal-auth";
import {
  createKrescoOnlyService,
  ensureCanonicalServicesSeeded,
  importFullCatalogFromAltegio,
  importSalonServicesFromAltegio,
  listSalonServices,
  updateSalonService,
} from "@/lib/journal/services";
import type { SalonServiceKind } from "@/lib/journal/kind";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const auth = await requireJournalSection(req, "view");
  if (auth instanceof NextResponse) return auth;
  try {
    await ensureCanonicalServicesSeeded();
    const includeInactive = req.nextUrl.searchParams.get("all") === "1";
    const services = await listSalonServices(includeInactive);
    // Після перемикання каталог веде Kresco: сторінка ховає кнопки імпорту з Altegio
    const { isKrescoMaster } = await import("@/lib/kresco-mode");
    return NextResponse.json({ ok: true, services, altegioImportDisabled: await isKrescoMaster() });
  } catch (err) {
    console.error("[api/admin/journal/services] GET error:", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Помилка послуг" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireJournalSection(req, "edit");
  if (auth instanceof NextResponse) return auth;
  try {
    const body = await req.json().catch(() => ({}));

    if (body.action === "create") {
      const service = await createKrescoOnlyService({
        title: String(body.title || ""),
        kind: String(body.kind || "other") as SalonServiceKind,
        durationSec: body.durationSec != null ? Number(body.durationSec) : body.durationMin != null ? Number(body.durationMin) * 60 : undefined,
        salePrice: body.salePrice != null ? Number(body.salePrice) : undefined,
      });
      return NextResponse.json({ ok: true, service });
    }

    if (body.action === "update" && body.id) {
      const service = await updateSalonService(String(body.id), {
        title: body.title != null ? String(body.title) : undefined,
        kind: body.kind != null ? (String(body.kind) as SalonServiceKind) : undefined,
        durationSec:
          body.durationSec != null
            ? Number(body.durationSec)
            : body.durationMin != null
              ? Number(body.durationMin) * 60
              : undefined,
        salePrice: body.salePrice != null ? Number(body.salePrice) : undefined,
        isActive: typeof body.isActive === "boolean" ? body.isActive : undefined,
      });
      return NextResponse.json({ ok: true, service });
    }

    if (body.action === "kind" && body.id) {
      const service = await updateSalonService(String(body.id), {
        kind: String(body.kind) as SalonServiceKind,
      });
      return NextResponse.json({ ok: true, service });
    }

    // «В Altegio як…»: під якою послугою Altegio дублювати рядок послуги лише з Kresco
    if (body.action === "writeAs" && body.id) {
      const altegioServiceId = Number(body.altegioServiceId) || 0;
      const service = await updateSalonService(String(body.id), {
        altegioWriteAs: altegioServiceId > 0 ? { altegioServiceId, title: String(body.altegioTitle || "") } : null,
      });
      return NextResponse.json({ ok: true, service });
    }

    // Оновлення повної ціни Kresco (mapped і kresco-only)
    if (body.action === "salePrice" && body.id) {
      const service = await updateSalonService(String(body.id), {
        salePrice: Number(body.salePrice) || 0,
      });
      return NextResponse.json({ ok: true, service });
    }

    // Після перемикання імпорт каталогу з Altegio вимкнено: Kresco головний (повний імпорт міг би переписати послуги)
    const isImport = body.action === "catalogPreview" || body.action === "catalogImport" || !body.action;
    if (isImport) {
      const { isKrescoMaster } = await import("@/lib/kresco-mode");
      if (await isKrescoMaster()) {
        return NextResponse.json(
          { ok: false, error: "Після перемикання на Kresco каталог ведеться в Kresco — імпорт з Altegio вимкнено" },
          { status: 409 },
        );
      }
    }

    // Повний імпорт каталогу Altegio: спершу перегляд (без запису), потім запис
    if (body.action === "catalogPreview" || body.action === "catalogImport") {
      const result = await importFullCatalogFromAltegio(body.action === "catalogPreview");
      const services = await listSalonServices(true);
      return NextResponse.json({ ok: true, result, services });
    }

    // Імпорт: оновлення мапінгу + список незмаплених (без 1:1 дублів у каталозі)
    const result = await importSalonServicesFromAltegio();
    const services = await listSalonServices(true);
    return NextResponse.json({ ok: true, result, services });
  } catch (err) {
    console.error("[api/admin/journal/services] POST error:", err);
    const message = err instanceof Error ? err.message : "Помилка послуг";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
