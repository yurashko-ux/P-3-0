// Вирівнювання реєстру завдатків за знімком Altegio (день перемикання на Kresco).
// GET — сухий прогін, POST — запис у реєстр.

import { NextRequest, NextResponse } from "next/server";
import { alignDepositLedgerToAltegio } from "@/lib/deposits/align";
import { isDirectAdminAuthorizedAsync } from "@/lib/direct-admin-auth";
import { getAuthContext } from "@/lib/auth-rbac";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function run(req: NextRequest, apply: boolean) {
  if (!(await isDirectAdminAuthorizedAsync(req))) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  try {
    const auth = await getAuthContext(req).catch(() => null);
    const actorName = auth?.type === "user" ? auth.userName : "Суперадмін";
    return NextResponse.json({ ok: true, ...(await alignDepositLedgerToAltegio({ apply, actorName })) });
  } catch (err) {
    console.error("[api/admin/deposits/align] Помилка:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Помилка вирівнювання завдатків" },
      { status: 500 },
    );
  }
}

export async function GET(req: NextRequest) {
  return run(req, false);
}

export async function POST(req: NextRequest) {
  return run(req, true);
}
