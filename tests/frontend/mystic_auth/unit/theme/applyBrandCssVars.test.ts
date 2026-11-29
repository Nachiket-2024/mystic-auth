// The brand colour that reaches the page: the signed-in user's pick wins over
// the project's theme file, and dark mode switches the canvas and sidebar.
import { describe, it, expect, vi } from 'vitest';

vi.mock('@app/theme', () => ({
  default: { brandColor: '#4338ca', cssVars: { '--radius-control': '0.25rem' } },
}));

import { generateBrandScale } from '@/theme/generateBrandScale';
import { deriveCanvasFrom, deriveSidebar } from '@/theme/appearanceThemeOverrides';
import { useAppearanceStore } from '@/store/appearanceStore';
import { useThemeStore } from '@/store/themeStore';

const css = (name: string) => document.documentElement.style.getPropertyValue(name);

describe('brand CSS variables', () => {
  it('applies project overrides, then follows the user pick and colour mode', async () => {
    useThemeStore.setState({ colorMode: 'light' });
    useAppearanceStore.setState({ brandColor: null });

    await import('@/theme/applyBrandCssVars');

    const project = generateBrandScale('#4338ca');
    expect(css('--radius-control')).toBe('0.25rem');
    expect(css('--brand-500')).toBe(project[500]);
    expect(css('--bg-sidebar')).toBe(deriveSidebar(project).light);

    useAppearanceStore.setState({ brandColor: '#0f766e' });
    const picked = generateBrandScale('#0f766e');
    expect(css('--brand-500')).toBe(picked[500]);
    expect(css('--bg-canvas-from')).toBe(deriveCanvasFrom(picked).light);

    useThemeStore.setState({ colorMode: 'dark' });
    expect(css('--bg-canvas-from')).toBe(deriveCanvasFrom(picked).dark);
    expect(css('--bg-sidebar')).toBe(deriveSidebar(picked).dark);
  });
});
