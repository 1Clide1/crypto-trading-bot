# WCAG 2.2 AA check

Audited on 2027-01-02 by inspecting `web/index.html`, `web/src/style.css`, and the main page and Settings views (`main.tsx`, `Settings.tsx`, `CloudModels.tsx`, `Usage.tsx`, `Agents.tsx`, `Backtests.tsx`, `Candles.tsx`, `Picker.tsx`, `Guide.tsx`, `lib.tsx`), plus computing exact WCAG relative-luminance contrast ratios for the light and dark palettes.

> Note: This is a static code and contrast audit. It has **not** yet been run in a live browser with a screen reader (NVDA / VoiceOver), keyboard-only walkthrough at 200% zoom / 320 px reflow, or an automated axe-core scan.

## What already passes

- **Document language & title (3.1.1, 2.4.2):** `<html lang="en">` and `<title>Trading desk</title>` in `web/index.html`.
- **Text & accent contrast (1.4.3):** All text colors in both light (`#e5efef` / `#ffffff`) and dark (`#08151d` / `#132832`) themes exceed 4.5:1:
  - Light: `--c-ink` 12.92:1, `--c-soft` 6.09:1, `--c-claude` 6.21:1, `--c-grok` 6.71:1, `--c-openai` 5.80:1, `--c-gemini` 5.37:1, `--c-up` 6.14:1, `--c-down` 5.38:1.
  - Dark: `--c-ink` 17.25:1, `--c-soft` 9.89:1, `--c-claude` 12.63:1, `--c-grok` 10.89:1, `--c-openai` 10.72:1, `--c-gemini` 9.86:1, `--c-up` 11.45:1, `--c-down` 8.14:1.
  - On-fill badges (`#10212a` on pastel fills): `--accent` 11.66:1, `--mint` 10.22:1, `--sky` 9.71:1, `--apricot` 9.56:1, `--gemini-fill` 8.97:1, `--pink` 7.26:1.
- **Focus visible (2.4.7):** `:focus-visible { outline: 2px solid var(--c-claude); outline-offset: 2px; }` in `web/src/style.css` (6.21:1 light, 12.63:1 dark).
- **Reduced motion (2.3.3):** `@media (prefers-reduced-motion: reduce)` disables animations in `web/src/style.css`, and `AgentRing` checks `matchMedia('(prefers-reduced-motion: reduce)')`.
- **Native modal dialogs for Settings & Picker (2.1.2, 4.1.2):** `Settings.tsx` and `Picker.tsx` use `<dialog>.showModal()` with `aria-label` / `aria-labelledby` and Escape to close.
- **Settings tablist keyboard navigation (2.1.1):** `Settings.tsx` implements roving `tabIndex`, `ArrowLeft`/`ArrowRight`/`Home`/`End`, and `aria-controls`.
- **Meters & error alerts (4.1.2, 4.1.3):** Usage bars use `role="meter"` with `aria-valuenow`/`min`/`max`; errors render in `<p role="alert">`.

## Small issues fixed in this commit

1. **Gemini agent badge contrast in light mode (1.4.3):** `var(--c-gemini)` (`#1a5fb4`) behind `#10212a` text had 2.62:1 contrast. Added `--gemini-fill: #8ec5ff` (8.97:1) and switched `web/src/Agents.tsx` to use it.
2. **Cloud Models tablist keyboard navigation (2.1.1, 4.1.2):** Added roving `tabIndex`, `aria-controls="cloud-model-panel"`, panel `id`, and Arrow/Home/End key handling in `web/src/CloudModels.tsx`.
3. **Bypass blocks / skip link (2.4.1):** Added a keyboard-focusable "Skip to live market" link at the top of `web/src/main.tsx` targeting `#live-market`.
4. **Candlestick chart accessible name (1.1.1):** Added `role="img"` and a summary `aria-label` to `web/src/Candles.tsx`.
5. **Backtests table column scope (1.3.1):** Added `scope="col"` to `<th>` headers in `web/src/Backtests.tsx`.

## Open issues (still to fix or test in a live browser)

- **Guide & Splash overlay focus management (`web/src/Guide.tsx`, 2.1.2, 2.4.3):** `Splash` and the guided tour use a `<div role="dialog" aria-modal="true">` instead of `<dialog>.showModal()`. Tab can move behind the overlay and Escape does not close the tour.
- **Table captions and `scope="col"` (`Analytics.tsx`, `Changes.tsx`, `Exams.tsx`, `ResultVersions.tsx`, 1.3.1):** Data tables rely on nearby headings instead of `<caption>` / `aria-labelledby`, and most `<th>` elements omit `scope="col"`.
- **Live status announcements (`main.tsx`, `Terminal.tsx`, 4.1.3):** Scan state, mode changes, and feed refresh updates are visual only and not announced in a polite `aria-live` region.
- **Non-text data alternatives for charts (`Candles.tsx`, `Charts.tsx`, 1.1.1):** Screen readers get a chart summary label, not a table or text breakdown of individual candles/points.
- **Target sizes and reflow (`CloudModels.tsx`, `Backtests.tsx`, `Terminal.tsx`, 1.4.10, 2.5.8):** Primary buttons (`min-h-9`) and picker rows (`min-h-11`) meet WCAG 2.2 target size (24x24 CSS px), but inline text buttons ("copy the link", table strategy buttons) should be measured at 200% zoom and 320 px width in a real browser.
- **Live browser & screen-reader verification:** Run an automated axe-core pass and a keyboard + screen-reader walkthrough once the app is open in preview.
