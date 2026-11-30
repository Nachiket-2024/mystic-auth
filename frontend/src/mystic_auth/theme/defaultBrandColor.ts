import { BRAND_COLOR } from "../core/settings";
import appThemeOverrides from "../../app/theme";

/** The brand color in effect until a user picks their own: app/theme.ts's
 * override if set, otherwise VITE_BRAND_COLOR or the shipped default. */
export const DEFAULT_BRAND_COLOR = appThemeOverrides.brandColor ?? BRAND_COLOR;
