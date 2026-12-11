import { AlertCircle, CheckCircle2 } from "lucide-react";
import { getTranslations } from "next-intl/server";

type Raw = Record<string, string | string[] | undefined>;

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
const count = (value: string | string[] | undefined) => {
  const n = Number.parseInt(one(value) ?? "", 10);
  return Number.isFinite(n) && n >= 0 && n < 1_000_000 ? n : 0;
};
/** A SKU / serial label: ordinary code characters only, so the URL can never inject text. */
const label = (value: string | string[] | undefined) => {
  const text = one(value) ?? "";
  return /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,39}$/.test(text) ? text : "";
};
/**
 * Message keys come from the URL. Only plain identifiers that are not inherited object properties may be looked up
 * (`?error=constructor` or `__proto__` would otherwise resolve to something that is not a message).
 */
const isMessageKey = (key: string | undefined): key is string => !!key && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(key) && !(key in Object.prototype);

/**
 * Banner driven by the URL after a redirect:
 *   ?notice=<key>&n=<count>&skipped=<count>   → green confirmation (`notices.*`)
 *   ?error=<key>&n=<number>                   → red problem        (`errors.*`)
 *
 * Only keys that exist in those namespaces render, and only numbers are
 * interpolated, so a hand-edited URL can't inject text or markup.
 */
export async function Notice({ searchParams }: { searchParams: Raw }) {
  const noticeCandidate = one(searchParams.notice);
  const errorCandidate = one(searchParams.error);
  const noticeKey = isMessageKey(noticeCandidate) ? noticeCandidate : undefined;
  const errorKey = isMessageKey(errorCandidate) ? errorCandidate : undefined;
  const values = {
    count: count(searchParams.n),
    skipped: count(searchParams.skipped),
    max: count(searchParams.n),
    sku: label(searchParams.sku),
    serial: label(searchParams.sku),
    received: count(searchParams.n),
  };

  const [tNotice, tError] = await Promise.all([getTranslations("notices"), getTranslations("errors")]);
  const format = (t: unknown, key: string) => (t as (k: string, v: object) => string)(key, values);

  return (
    <>
      {errorKey && tError.has(errorKey as never) && (
        <div role="alert" className="mb-5 flex items-center gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm font-medium text-destructive">
          <AlertCircle className="size-4 shrink-0" aria-hidden />
          {format(tError, errorKey)}
        </div>
      )}
      {noticeKey && tNotice.has(noticeKey as never) && (
        <div role="status" className="mb-5 flex items-center gap-2.5 rounded-lg border border-success/30 bg-success/10 px-4 py-3 text-sm font-medium text-success">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden />
          {format(tNotice, noticeKey)}
        </div>
      )}
    </>
  );
}
