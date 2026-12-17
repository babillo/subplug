"use client";
// System page: "Check Monnify connection" signs in to Monnify once and shows the result.
import { useState } from "react";

import { Button, Notice } from "@/components/ui";
import { api, ApiError } from "@/lib/client/api";

type Result = {
  ok: boolean;
  colo: string | null;
  ms: number;
  error?: string;
  fingerprint?: string[];
  supportReport?: string | null;
};

export function MonnifyCheck() {
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);

  async function check() {
    setBusy(true);
    try {
      setResult(await api<Result>("/api/admin/system/monnify-check", {}));
    } catch (e) {
      setResult({
        ok: false,
        colo: null,
        ms: 0,
        error: e instanceof ApiError ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  }

  const where = result?.colo ? ` (Cloudflare ${result.colo})` : "";
  return (
    <div className="grid gap-2">
      <Button
        variant="secondary"
        className="justify-self-start"
        onClick={() => void check()}
        disabled={busy}
      >
        {busy ? "Checking…" : "Check Monnify connection"}
      </Button>
      {result &&
        (result.ok ? (
          <Notice tone="ok">
            Monnify sign-in works{where}, {result.ms} ms.
          </Notice>
        ) : (
          <Notice tone="bad">
            Monnify sign-in failed{where}: {result.error}
          </Notice>
        ))}
      {result?.supportReport && (
        <div className="grid gap-1 text-sm">
          <p className="text-muted">
            Details for Monnify support (only what Monnify sent back, never our keys):
          </p>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-line p-3 font-mono text-xs">
            {result.supportReport}
          </pre>
          <Button
            variant="secondary"
            className="justify-self-start"
            onClick={() => void navigator.clipboard?.writeText(result.supportReport ?? "")}
          >
            Copy details
          </Button>
        </div>
      )}
      {result?.fingerprint && (
        <div className="grid gap-1 text-sm">
          <p className="text-muted">
            Key fingerprint (never the keys). Compare with <code>pnpm monnify:fingerprint</code> on
            your laptop: the same code means the same keys.
          </p>
          <ul className="font-mono text-xs">
            {result.fingerprint.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
