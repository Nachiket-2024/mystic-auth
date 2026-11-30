# Appearance: Per-User Brand Color
---

*New to a term here? See the [Frontend Glossary](../glossary/frontend.md).*

Lets a signed-in user pick their own brand accent color from Account Settings, re-skinning buttons, focus rings, the page-background gradient, the in-app logo badge, and the browser-tab favicon for themselves, on any device they sign into. This is separate from the app-wide default brand color (`BRAND_COLOR`/`VITE_BRAND_COLOR`, see below), which is what every user starts from. A user's own pick, once saved, overrides that default client-side, only for them; it never changes what anyone else sees.

---

## Default brand color

The app-wide default is one env var, not a code edit: `BRAND_COLOR` in the
active runtime env file (normally `env/mystic_auth/.env.dev` for dev, or the
matching mode file; downstream-only overrides belong in `env/app/`). It is
aliased to `VITE_BRAND_COLOR` for the frontend build, the same pattern as
`APP_NAME` uses; see [Environment configuration](../template-usage/quickstart.md#environment-configuration).
It ships as terracotta (`#b5533c`). The backend reads the same `BRAND_COLOR` for the verification and password-reset emails, so one value re-skins the UI and those emails together. See [Where the brand shows up](#where-the-brand-shows-up) for exactly which surface reads which setting. `frontend/src/mystic_auth/core/settings.ts`
reads it (falling back to that same terracotta if unset), and
`frontend/src/mystic_auth/theme/applyBrandCssVars.ts` feeds it through
`generateBrandScale`, the same generator described below, to write the whole
`--brand-*` CSS variable scale plus the canvas-gradient/sidebar tints onto
`<html>` at startup - after `frontend/src/app/theme.ts`'s own `brandColor`
override (if any), and before a signed-in user's own pick, which still wins
client-side for that user.

Need more than a single color, for example a hand-authored scale that doesn't fit the generator's lightness ladder? `frontend/src/app/theme.ts` still exists for that; see [Frontend Customization: Theme](../template-usage/frontend-customization.md#frontend-customization).


---

## Where the brand shows up

The web app and the emails share one logo file, the app name and the default color.

| Surface | Color | Logo | App name |
| --- | --- | --- | --- |
| Web app (sidebar, auth pages) | The signed-in user's own pick, else `frontend/src/app/theme.ts` `brandColor`, else `VITE_BRAND_COLOR` (aliased from `BRAND_COLOR`) | `frontend/public/logo.png` if present, else the generated badge in the current color | `VITE_APP_NAME` (aliased from `APP_NAME`) |
| Browser tab icon | Same as the web app | `VITE_APP_FAVICON_URL` if set, else the generated badge | n/a |
| Verification and password-reset emails | Always `BRAND_COLOR` | The same `frontend/public/logo.png` if present, else a badge generated on the server from `BRAND_COLOR` (`emails/email_logo.py`, `emails/brand_logo.py`), attached inline as `cid:brand-logo` | `APP_NAME` |

What follows from that:

- **Shared on purpose:** `BRAND_COLOR` and `APP_NAME` are one env value each, aliased to the `VITE_` names for the frontend build. Change them once and the web app default and the emails agree.
- **One logo file, no settings:** save your logo as `frontend/public/logo.png`. The web app and the emails both use it. Use a PNG under 256 KB: mail clients drop SVG, and a larger or non-PNG file logs a warning and emails fall back to the generated badge (the web app still shows it). It is sized to 32 or 44 px tall in the app and 44 px in emails. Rebuild the frontend and backend images afterwards. In dev, restart the frontend container; emails pick the file up without a restart. On the web, the image replaces both the badge and the wordmark.
- **The tab icon is separate:** a wide logo rarely works at 16x16. Replace `frontend/public/favicon.svg`, or set `VITE_APP_FAVICON_URL` to a path on your own site (the production content security policy blocks images from other origins). The generated badge has the same shape as `favicon.svg` and `theme/brandIcon.ts`. It is drawn as a PNG and attached to each message, so nothing has to be hosted.
- **Moving from the old settings:** `VITE_APP_LOGO_URL` and `EMAIL_LOGO_PATH` are no longer read. Save the image as `frontend/public/logo.png`, then remove those lines and any logo mount.
- **Per-user colors do not reach emails.** A user's pick in Account Settings changes only their own UI. An email is built before anyone is signed in, for an address that may not have an account yet.
- **A `theme.ts` override does not reach emails.** `frontend/src/app/theme.ts` is frontend code. To change the color emails use, set `BRAND_COLOR`.
---

## Feature map

| Layer | Files | Responsibility |
|---|---|---|
| Persistence | `backend/mystic_auth/user/user_model.py`, `user_schema.py` | Nullable `users.brand_color` column (`#rrggbb`, max length 7). `NULL` means "use the app default," never a stored literal default, so re-skinning `app/theme.ts` still reaches every user who hasn't set their own. |
| API | `PUT /users/me` (`UserUpdate.brand_color`, validated against a hex-color regex) | Same route self-service name/password updates go through; an explicit `null` resets to the app default, using the same `exclude_unset` semantics as every other field on that schema. |
| Client cache | `frontend/src/mystic_auth/store/appearanceStore.ts` | Zustand store holding the active `brandColor` (`string \| null`), backed by a `localStorage` cache (`brand-color` key), the same "store + localStorage" split used for color mode, font size, and language. |
| CSS variable overrides | `frontend/src/mystic_auth/theme/applyBrandCssVars.ts`, `theme/appearanceThemeOverrides.ts` | Subscribes to the store (and to `themeStore.ts`'s color mode) and writes `--brand-50..900` plus `--bg-canvas-from`/`--bg-sidebar` straight onto `<html>.style` whenever either changes - no rebuild step, since every other brand-derived token in `theme/tailwind-tokens.css` already references `var(--brand-*)` itself. |
| Scale generation | `frontend/src/mystic_auth/theme/generateBrandScale.ts` | Turns one picked hex into a full 50-900 color scale. |
| Favicon/meta | `frontend/src/mystic_auth/theme/applyFaviconAndMetaColor.ts`, `theme/brandIcon.ts` | Updates the `<link rel="icon">` and `<meta name="theme-color">` DOM elements directly, since those sit outside the CSS variable system entirely. |
| UI | `frontend/src/mystic_auth/account_settings/AppearanceCard.tsx` | The Account Settings card: color picker, hex input, live light/dark preview, contrast warning, Save/Reset. |
| Server reconciliation | `frontend/src/mystic_auth/auth/current_user/useCurrentUserQuery.ts` (`useAuthSession`) | Applies the server's real, stored `brand_color` once `GET /auth/me` resolves, overriding whatever the local cache guessed. |

---

## How overriding CSS variables directly stays correct in both modes

A theming system that compiles light/dark conditions as one CSS rule per usage site (e.g. a separate `.dark &` rule generated at each call site, rather than a single global custom-property override) would make a plain post-hoc variable override silently fail to apply dark-mode values: the override only ever reaches the light-mode rule, since there's no single shared variable the dark-mode rule itself reads. `theme/tailwind-tokens.css` avoids this by keeping theming as a `:root` block plus a single `.dark`-scoped override block: every brand-derived token (`--brand-fg`, `--brand-subtle`, `--brand-selected`, etc.) is itself just `var(--brand-*)`, resolved once per paint, so overriding the raw `--brand-50..900` steps in `applyBrandCssVars.ts` is enough for all of them to follow in both modes. The one exception is `--bg-canvas-from`/`--bg-sidebar`, which don't derive from the brand scale at all (see below) - `applyBrandCssVars.ts` reads `themeStore.ts`'s current color mode directly to pick the right value of the pair.

Because `AppearanceCard.tsx` reads and writes the same store `applyBrandCssVars.ts` subscribes to, every pick applies live across the whole app immediately: there is no separate preview mechanism to keep in sync. The color picker's own preview boxes call `generateBrandScale`/`deriveCanvasFrom` directly, so what's shown on the card is provably the same output the rest of the app will render, not an approximation of it.

---

## Color scale generation

`generateBrandScale(hex)` (`theme/generateBrandScale.ts`) keeps the picked color's hue (and roughly its saturation) fixed, and interpolates lightness across a `LIGHTNESS_LADDER` calibrated against the shipped default's terracotta scale, so an arbitrary input hue lands at roughly the same visual weight and contrast per step as that hand-tuned scale, without per-color manual re-tuning. Saturation is tapered slightly at the darkest steps (`SATURATION_MULTIPLIER`) so `900` doesn't read as an oversaturated near-black. `contrastRatio(a, b)` (WCAG contrast, via the `colord` `a11y` plugin) backs `AppearanceCard.tsx`'s low-contrast warning, checked against `scale["600"]` on white.

The page background gradient's start color (`--bg-canvas-from`, the CSS variable every `AppLayout`/`AuthLayout`/`LandingPage` gradient reads) is derived from this same scale rather than picked separately (`deriveCanvasFrom` in `appearanceThemeOverrides.ts`, the same function `applyBrandCssVars.ts` calls to build the app-wide default's canvas tint from `BRAND_COLOR`): a muted tint of `scale["600"]` in light mode, and a 75/25 blend of a stock near-black with `scale["900"]` in dark mode. A flat `scale["900"]` wash read as too strong at the top of a dark viewport; plain gray alone read as unbranded. `--bg-canvas`, `--bg-canvas-to`, and `--bg-surface` stay at their stock values in both modes; only the gradient's start color (and, via the matching `deriveSidebar`, `--bg-sidebar`) moves with the user's pick.

```mermaid
%%{init: {"themeVariables": {"lineColor": "#334155"}} }%%
flowchart TD
    Hex["User picks a hex color<br/>(native color input or typed hex)"] --> Scale["generateBrandScale(hex)<br/>50-900 color scale"]
    Scale --> Overrides["applyBrandCssVars()<br/>--brand-* + --bg-canvas-from/--bg-sidebar"]
    Scale --> Icon["getBrandIconDataUri(hex)<br/>brandIcon.ts"]
    Overrides --> Vars["Sets CSS custom properties<br/>directly on document.documentElement"]
    Icon --> Favicon["applyFaviconAndMetaColor()<br/>favicon link + theme-color meta"]
    Vars --> Live["Live everywhere: buttons,<br/>focus rings, canvas gradient, logo badge"]
    linkStyle default stroke:#334155,stroke-width:2px
```

---

## Applying and persisting a pick

1. **Every drag/keystroke on the picker** updates `AppearanceCard`'s own local `draftBrand` state immediately (cheap, local only), so the swatch and this card's own preview boxes track the pointer with no lag.
2. **Committing to `appearanceStore`** (which triggers `applyBrandCssVars.ts`'s CSS variable writes) is debounced 100ms (`COMMIT_DEBOUNCE_MS`). Committing on every single `input` event while dragging the native color picker's saturation/hue square previously blocked the main thread continuously: Chromium's built-in color picker popup shares the page's renderer process, so a busy main thread stalls the picker's own drag tracking too, not just React's re-render.
3. **Save** (`handleSave`) commits the debounced value immediately, then calls `PUT /users/me` with `{ brand_color: draftBrand }` via `useUpdateMyAccountMutation`, which invalidates the current-user query on success.
4. **Reset** (`handleReset`) sets the local store back to `null` (the app-wide default from `BRAND_COLOR`, shown in the picker) and calls `PUT /users/me` with `{ brand_color: null }`, clearing the stored override.
5. Both mutations reuse the same `PUT /users/me` route self-service name/password changes go through; a `brand_color` change alone never rotates session cookies (only a password change does, see `sessionRotationGuard.ts`).

---

### Reconciliation on login and across devices

The store's `initialBrandColor` (read from `localStorage` at module load, before React's first paint, same as `themeStore.ts`'s color-mode handling) is only ever a locally cached guess, applied eagerly so there's no flash of the default color before the app finishes loading. `useAuthSession` (`useCurrentUserQuery.ts`) is the source of truth: once `GET /auth/me` resolves, it calls `appearance.setBrandColor(data.brand_color ?? null)` with the server's real, stored value, overriding whatever the local cache guessed, e.g. after picking a color on another device, or on a browser that never set anything locally. On a failed/expired session, it resets to `null` (the app default) the same way.

---

## Production checks

- Backend unit tests cover `UserUpdate.brand_color`'s hex-format validation and the `PUT /users/me` handler's null-reset behavior.
- Frontend unit tests cover `generateBrandScale`'s output shape and `contrastRatio`, and `AppearanceCard.tsx`'s debounced commit, save, and reset flows.

---

## Where to go next

- [Frontend Customization](../template-usage/frontend-customization.md): the app-wide default brand color (`app/theme.ts`) this feature overrides per user.
- [Frontend Architecture](../architecture/frontend.md): where `theme/` and `store/` fit into the rest of `frontend/src/mystic_auth/`.

---
