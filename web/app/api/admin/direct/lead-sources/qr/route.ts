// Розділ «Джерела»: SVG-файл QR-коду офлайн-джерела для друкарні (номер у центрі коду).

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthContext } from "@/lib/auth-rbac";
import { isPreviewDeploymentHost } from "@/lib/auth-preview";
import { buildQrSvg, qrLink } from "@/lib/lead-sources-offline";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function allowed(req: NextRequest): Promise<boolean> {
  const host = req.headers.get("host") || "";
  if (isPreviewDeploymentHost(host)) return true;
  const auth = await getAuthContext(req);
  if (!auth) return false;
  if (auth.type === "superadmin") return true;
  const level = auth.permissions.leadsSourcesSection || auth.permissions.statsSection;
  return level === "edit" || level === "view";
}

export async function GET(req: NextRequest) {
  if (!(await allowed(req))) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const id = (req.nextUrl.searchParams.get("id") || "").trim();
  const source = id ? await prisma.leadSource.findUnique({ where: { id } }) : null;
  if (!source || source.kind !== "offline" || !source.qrNumber) {
    return NextResponse.json({ ok: false, error: "Офлайн-джерело з QR не знайдено" }, { status: 404 });
  }
  const svg = buildQrSvg(source.qrNumber);
  console.log("[leads] Завантаження QR", { code: source.code, qrNumber: source.qrNumber, link: qrLink(source.qrNumber) });
  return new NextResponse(svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      ...(req.nextUrl.searchParams.get("download") === "1"
        ? { "Content-Disposition": `attachment; filename="QR-${source.qrNumber}.svg"` }
        : {}),
      "Cache-Control": "no-store",
    },
  });
}
