// POST /api/admin/system/monnify-check — signs in to Monnify once with the site's keys and says
// whether it worked, plus which Cloudflare data centre ran the check and a harmless fingerprint of
// the keys (to compare with `pnpm monnify:fingerprint` on the laptop). Admin only; no money moves.
import { formatFingerprint, FundingGatewayError, monnifyFingerprint } from "@repo/core";

import { cloudflareColo, getServices } from "@/lib/server/services";
import { requireAdmin } from "@/lib/server/session";

export async function POST(request: Request) {
  const admin = await requireAdmin(request);
  if (admin instanceof Response) return admin;
  const started = Date.now();
  const colo = cloudflareColo();
  const fingerprint = formatFingerprint(monnifyFingerprint(process.env));
  try {
    await getServices().fundingGateway().checkConnection();
    return Response.json({ ok: true, colo, ms: Date.now() - started, fingerprint });
  } catch (error) {
    return Response.json({
      ok: false,
      colo,
      ms: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
      fingerprint,
      supportReport: supportReport(error, new Date(started)),
    });
  }
}

/**
 * What Monnify support asks for to trace a failed request: endpoint and method, time (with
 * timezone), their full reply and its headers. Only what Monnify sent back — never our keys.
 */
function supportReport(error: unknown, at: Date): string | null {
  if (!(error instanceof FundingGatewayError)) return null;
  const base = (process.env.MONNIFY_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const lagos = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(at);
  const headers = Object.entries(error.responseHeaders ?? {})
    .map(([name, value]) => `  ${name}: ${value}`)
    .join("\n");
  return [
    `Endpoint: POST ${base}/api/v1/auth/login`,
    `Time: ${at.toISOString()} (UTC) = ${lagos} WAT (Africa/Lagos)`,
    `HTTP status: ${error.httpStatus ?? "none"}`,
    `Response body: ${typeof error.raw === "string" ? error.raw : JSON.stringify(error.raw)}`,
    `Response headers:\n${headers || "  (none)"}`,
  ].join("\n");
}
