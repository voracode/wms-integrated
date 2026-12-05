import { checkHealthShared } from "@/lib/health";

export const dynamic = "force-dynamic";

/**
 * GET /api/health — readiness for the load balancer, PM2 and uptime monitors. No sign-in (the proxy exempts it), no
 * business data: a status and three yes/no checks. 200 = ok or degraded (the site works; look at `checks`), 503 = the
 * database is unreachable. `?live=1` answers 200 without touching any dependency (a pure "is the process up" probe).
 */
export async function GET(request: Request): Promise<Response> {
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  if (new URL(request.url).searchParams.get("live") === "1") {
    return Response.json({ status: "ok", uptimeSeconds: Math.round(process.uptime()) }, { headers });
  }
  try {
    const report = await checkHealthShared();
    return Response.json(report, { status: report.status === "down" ? 503 : 200, headers });
  } catch {
    return Response.json({ status: "down" }, { status: 503, headers });
  }
}

export const HEAD = GET;
