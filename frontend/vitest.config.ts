import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dirname = path.dirname(fileURLToPath(import.meta.url));

// Test files live at ../tests/frontend, outside this project's root, per
// the repository's top-level tests/backend + tests/frontend layout. Node's
// (and Vite's) module resolution for bare specifiers walks *up* from the
// importing file's own directory looking for a node_modules folder; since
// tests/frontend is a sibling of frontend/, not a descendant, that walk
// never reaches frontend/node_modules and bare imports (axios-mock-adapter,
// @testing-library/*, etc.) fail to resolve. The dependencies must stay
// owned by the frontend project (no root node_modules, no duplicated
// installs), see the resolveExternalTestImports plugin below, which
// fixes resolution instead of relocating dependencies.
const externalTestsDir = path.resolve(dirname, '../tests/frontend').replace(/\\/g, '/');

const appTestSetup = path.resolve(externalTestsDir, 'app/setup.ts');

/**
 * Vite plugin: for source files outside this project root (i.e. under
 * tests/frontend), re-resolve their bare-specifier imports as if they were
 * imported from inside frontend/src instead. Uses Vite's own resolver
 * (`this.resolve`) rather than a raw `require.resolve` fallback, so
 * resolution behaves identically to a normal in-project import (respects
 * package.json "exports"/"browser" fields, conditions, etc.): the only
 * difference is which directory the upward node_modules search starts
 * from. Imports from files inside frontend/ are left untouched; they
 * already resolve correctly through Vite's default pipeline.
 */
function resolveExternalTestImports(): Plugin {
  const fakeInternalImporter = path.join(
    dirname,
    'src',
    '__external_test_import__.ts',
  );

  return {
    name: 'resolve-external-test-imports',
    enforce: 'pre',

    async resolveId(
      source: string,
      importer: string | undefined,
    ): Promise<string | null> {
      if (!importer) return null;

      if (
        source.startsWith('.') ||
        source.startsWith('/') ||
        path.isAbsolute(source)
      ) {
        return null;
      }

      const normalizedImporter = importer.replace(/\\/g, '/');

      if (!normalizedImporter.startsWith(externalTestsDir)) {
        return null;
      }

      const resolved = await this.resolve(source, fakeInternalImporter, {
        skipSelf: true,
      });

      return resolved?.id ?? null;
    },
  };
}

// Wiring with no behaviour to assert: the browser entry point, the fork's
// static theme settings, test setup and type declarations.
const startupAndSetupFiles = [
  'src/app/main.tsx',
  'src/app/theme.ts',
  'src/**/__tests__/**',
  'src/**/*.d.ts',
];

// Styling-only wrappers from the shadcn kit, with no project behaviour.
// badge, card and textarea are kit files nothing imports yet. Remove a file
// from this list when you add logic or brand styling to it. The customised
// ones (dialog, popover, select, sheet, tabs) are measured.
const unmodifiedUiPrimitives = [
  'alert', 'avatar', 'badge', 'badge-variants', 'button', 'button-variants', 'card',
  'checkbox', 'dropdown-menu', 'input', 'label', 'separator', 'skeleton', 'switch',
  'table', 'textarea', 'tooltip',
].map((name) => `src/mystic_auth/ui/shadcn/${name}.{ts,tsx}`);

export default defineConfig({
  plugins: [react(), resolveExternalTestImports()],

  resolve: {
    alias: {
      // Lets test files (and app source) import frontend/src/mystic_auth
      // modules with a stable, depth-independent path instead of brittle
      // relative chains like "../../../../../frontend/src/mystic_auth/api/auth_api".
      '@': path.resolve(dirname, 'src/mystic_auth'),
      // Separate alias for the thin app shell (App.tsx/main.tsx/sdk.ts/
      // app_sdk.ts) living outside mystic_auth/, only needed by the rare
      // test that exercises the app root directly (e.g. app_routing.test.tsx).
      '@app': path.resolve(dirname, 'src/app'),
    },
  },

  server: {
    // Vite's dev server restricts filesystem access to the project root by
    // default; without this, the test runner can't even read files under
    // ../tests.
    fs: {
      allow: ['..'],
    },
  },

  test: {
    globals: true,
    environment: 'jsdom',

    // Default is 5000ms. A handful of integration tests combine debounced
    // search input with several userEvent.type()/click() interactions,
    // which can approach that limit under CPU contention (e.g. many test
    // files running in parallel worker threads) even though each one runs
    // well under a second in isolation. 15000ms gives headroom for the
    // heaviest multi-mutation tests (e.g. the Policies dialog assign+revoke
    // round trip) under a loaded full-suite run without masking an actually
    // hung test.
    testTimeout: 15000,

    // The integration suite uses shared jsdom/browser-like resources and
    // axios-backed UI fixtures. On high-core hosts, Vitest's default worker
    // count can starve those resources and produce false timeouts in the
    // Users-page tests; two workers preserve useful parallelism while making
    // the full suite deterministic in local, CI, and Docker environments.
    maxWorkers: 2,

    include: [
      '../tests/frontend/**/*.test.{ts,tsx}',
    ],

    setupFiles: [
      './src/mystic_auth/__tests__/setup.ts',
      // A project's own setup (its translations, mocks or matchers), if it
      // has one. It runs second, after i18next is initialised.
      ...(existsSync(appTestSetup) ? [appTestSetup] : []),
    ],

    coverage: {
      provider: 'v8',
      reporter: [
        'text',
        'json',
        'html',
      ],
      // Every source file counts, including files no test imports. Pages the
      // Playwright suite also visits stay in: its runs are not measured here.
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        ...startupAndSetupFiles,
        ...unmodifiedUiPrimitives,
      ],
      // Keep every aggregate metric at or above the requested 90% floor.
      // Only enforced when coverage is actually collected (`vitest run
      // --coverage`, i.e. the `test:coverage` script CI runs); plain `test`
      // never evaluates these.
      thresholds: {
        statements: 90,
        branches: 90,
        functions: 90,
        lines: 90,
      },
    },
  },
});
