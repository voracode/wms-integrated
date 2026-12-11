import type { Locale } from "@/i18n/config";

/**
 * Round flags for the language picker. Drawn on a 24×24 square (they are cropped to a circle
 * by the caller), simplified enough to stay crisp at 32px. Emoji flags are not used: Windows
 * renders them as two letters.
 */
const FLAGS: Record<Locale, React.ReactNode> = {
  // Timor-Leste: red field, yellow and black triangles, white star.
  tet: (
    <>
      <rect width="24" height="24" fill="#dc241f" />
      <path d="M0 0v24l17-12z" fill="#ffc726" />
      <path d="M0 0v24l10.5-12z" fill="#000" />
      <path d="m4.2 8.9.9 2.7h2.8l-2.3 1.7.9 2.7-2.3-1.7-2.3 1.7.9-2.7-2.3-1.7h2.8z" fill="#fff" transform="translate(.3 -.4) scale(.96)" />
    </>
  ),
  // Portugal: green and red, armillary sphere and shield reduced to their silhouette.
  pt: (
    <>
      <rect width="24" height="24" fill="#d52b1e" />
      <rect width="9.6" height="24" fill="#006233" />
      <circle cx="9.6" cy="12" r="4.4" fill="#ffd100" />
      <path d="M7.4 9.4h4.4v3.4a2.2 2.2 0 0 1-4.4 0z" fill="#d52b1e" stroke="#fff" strokeWidth=".7" />
    </>
  ),
  // United Kingdom: Union Jack.
  en: (
    <>
      <rect width="24" height="24" fill="#012169" />
      <path d="M0 0l24 24M24 0L0 24" stroke="#fff" strokeWidth="4.2" />
      <path d="M0 0l24 24M24 0L0 24" stroke="#c8102e" strokeWidth="1.5" />
      <path d="M12 0v24M0 12h24" stroke="#fff" strokeWidth="7" />
      <path d="M12 0v24M0 12h24" stroke="#c8102e" strokeWidth="4" />
    </>
  ),
  // Indonesia: red over white.
  id: (
    <>
      <rect width="24" height="12" fill="#ce1126" />
      <rect y="12" width="24" height="12" fill="#fff" />
    </>
  ),
};

export function Flag({ locale, className }: { locale: Locale; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden focusable="false">
      {FLAGS[locale]}
    </svg>
  );
}
