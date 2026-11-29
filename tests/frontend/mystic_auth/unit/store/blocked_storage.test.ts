import { describe, it, expect, vi, afterEach } from "vitest";

// A browser that blocks site data throws on any access to window.localStorage.
function blockStorage() {
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("blocked", "SecurityError");
  });
}

describe("blocked localStorage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("still loads the preference stores and lets each setting change", async () => {
    blockStorage();
    vi.resetModules();

    const { useThemeStore } = await import("@/store/themeStore");
    const { useFontSizeStore } = await import("@/store/fontSizeStore");
    const { useAppearanceStore } = await import("@/store/appearanceStore");
    const { useLanguageStore } = await import("@/store/languageStore");

    useThemeStore.getState().setColorMode("dark");
    useThemeStore.getState().toggleColorMode();
    useFontSizeStore.getState().increaseFontSize();
    useAppearanceStore.getState().setBrandColor("#123456");
    useAppearanceStore.getState().setBrandColor(null);
    useLanguageStore.getState().setMode("hi");

    expect(useThemeStore.getState().colorMode).toBe("light");
    expect(useFontSizeStore.getState().fontSize).toBe("large");
    expect(useLanguageStore.getState().mode).toBe("hi");
  });

  it("still sends the token refresh in a browser without Web Locks", async () => {
    blockStorage();
    expect("locks" in navigator).toBe(false);
    const { runCrossTabRefresh } = await import("@/auth/session_lifecycle/crossTabRefresh");
    const request = vi.fn().mockResolvedValue({ status: 200 });

    await expect(runCrossTabRefresh(request)).resolves.toEqual({ status: 200 });
    expect(request).toHaveBeenCalledTimes(1);
  }, 3000);
});
