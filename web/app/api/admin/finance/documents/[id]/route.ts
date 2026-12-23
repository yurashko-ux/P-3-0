// Дії з документом Kresco: скасувати (разом із дублем в Altegio) або повторити дубль в Altegio.

import { NextRequest, NextResponse } from "next/server";
import { requireFinanceDocsSection } from "@/lib/finance/require-finance-docs-auth";
import { mirrorFinanceDocumentToAltegio, voidFinanceDocument } from "@/lib/finance/documents-altegio-mirror";
import { isKrescoMaster } from "@/lib/kresco-mode";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireFinanceDocsSection(req, "edit");
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const actorName = auth.type === "user" ? auth.userName : "Суперадмін";
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "");
    if (action === "void") {
      await voidFinanceDocument(id, actorName);
      return NextResponse.json({ ok: true });
    }
    if (action === "retry") {
      // Повтор дубля має сенс лише після перемикання на Kresco.
      if (!(await isKrescoMaster())) {
        return NextResponse.json({ ok: false, error: "Дубль в Altegio вмикається після перемикання на Kresco" }, { status: 400 });
      }
      const result = await mirrorFinanceDocumentToAltegio(id);
      return NextResponse.json({ ok: result.mirrored, error: result.error });
    }
    return NextResponse.json({ ok: false, error: "Невідома дія" }, { status: 400 });
  } catch (err) {
    console.error("[api/admin/finance/documents/[id]] POST error:", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Помилка" }, { status: 400 });
  }
}
