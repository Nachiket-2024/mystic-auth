import type { ReactElement } from 'react';
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';

import i18next from 'i18next';

import { APP_NAME } from '@/core/settings';
import { useAuthStore } from '@/store/authStore';
import PrivacyPolicyPage from '@app/legal/PrivacyPolicyPage';
import TermsOfServicePage from '@app/legal/TermsOfServicePage';

const initialAuthState = useAuthStore.getState();

// Titles and button labels are the project's own, so they come from its bundle.
const copy = (key: string) => i18next.t(key, { ns: 'legal' });
const title = (key: string) => i18next.t(key, { ns: 'legal', appName: APP_NAME });

function renderPage(ui: ReactElement) {
  return render(
      <MemoryRouter>{ui}</MemoryRouter>
  );
}

describe('PrivacyPolicyPage', () => {
  it('renders the policy heading and back buttons (top and bottom)', () => {
    renderPage(<PrivacyPolicyPage />);
    expect(screen.getByRole('heading', { level: 1, name: title('privacy.title') })).toBeInTheDocument();
    // Buttons, not links: back navigates browser history, not a fixed href.
    const backButtons = screen.getAllByRole('button', { name: copy('back') });
    expect(backButtons).toHaveLength(2);
  });

  it('discloses the actual data collected (session IPs and audit log retention)', () => {
    // Regression guard: these facts were flagged in the data-inventory
    // review and are easy to drop by accident in a content rewrite.
    renderPage(<PrivacyPolicyPage />);
    expect(screen.queryAllByText(/IP address and user agent/i)).not.toHaveLength(0);
    expect(screen.queryAllByText(/prior audit entries|prior audit entries.*not deleted/i)).not.toHaveLength(0);
  });

  it('covers passkey data, encrypted backups, tunnel providers and the access/erasure rights', () => {
    renderPage(<PrivacyPolicyPage />);
    expect(screen.queryAllByText(/register a passkey/i)).not.toHaveLength(0);
    expect(screen.queryAllByText(/encrypted database backups/i)).not.toHaveLength(0);
    expect(screen.queryAllByText(/Cloudflare, ngrok or Tailscale/i)).not.toHaveLength(0);
    expect(screen.queryAllByText(/GDPR.*CCPA/i)).not.toHaveLength(0);
  });
});

describe('TermsOfServicePage', () => {
  it('renders the terms heading and back buttons (top and bottom)', () => {
    renderPage(<TermsOfServicePage />);
    expect(screen.getByRole('heading', { level: 1, name: title('terms.title') })).toBeInTheDocument();
    const backButtons = screen.getAllByRole('button', { name: copy('back') });
    expect(backButtons).toHaveLength(2);
  });
});

describe('Back button navigation', () => {
  beforeEach(() => {
    useAuthStore.setState(initialAuthState, true);
  });

  it('returns to the page the visitor actually came from, not always the landing page', async () => {
    const user = userEvent.setup();
    render(
        <MemoryRouter initialEntries={['/account-settings', '/privacy']} initialIndex={1}>
          <Routes>
            <Route path="/account-settings" element={<div>Account Settings Page</div>} />
            <Route path="/privacy" element={<PrivacyPolicyPage />} />
          </Routes>
        </MemoryRouter>
    );

    await user.click(screen.getAllByRole('button', { name: copy('back') })[0]);
    expect(screen.getByText('Account Settings Page')).toBeInTheDocument();
  });

  it('falls back to /dashboard for a signed-in visitor landing directly on the document (no history)', async () => {
    useAuthStore.getState().setAuthenticated(true);
    const user = userEvent.setup();
    render(
        <MemoryRouter initialEntries={['/privacy']}>
          <Routes>
            <Route path="/dashboard" element={<div>Dashboard Page</div>} />
            <Route path="/privacy" element={<PrivacyPolicyPage />} />
          </Routes>
        </MemoryRouter>
    );

    await user.click(screen.getAllByRole('button', { name: copy('back') })[0]);
    expect(screen.getByText('Dashboard Page')).toBeInTheDocument();
  });

  it('falls back to the landing page for an unauthenticated visitor landing directly on the document', async () => {
    const user = userEvent.setup();
    render(
        <MemoryRouter initialEntries={['/terms']}>
          <Routes>
            <Route path="/" element={<div>Landing Page</div>} />
            <Route path="/terms" element={<TermsOfServicePage />} />
          </Routes>
        </MemoryRouter>
    );

    await user.click(screen.getAllByRole('button', { name: copy('back') })[0]);
    expect(screen.getByText('Landing Page')).toBeInTheDocument();
  });
});

describe('legal pages in every supported language', () => {
  // Regression guard: a missing or typo'd translation key leaves a raw
  // "{{...}}" placeholder in the rendered page instead of throwing.
  const languages = ['en', 'hi', 'mr', 'gu'] as const;

  afterEach(async () => {
    // Unmount every language-sensitive page before notifying i18next. The
    // automatic cleanup hook runs later, which otherwise updates mounted
    // React trees outside act() while resetting the language.
    cleanup();
    await i18next.changeLanguage('en');
  });

  // Uses a positive "matches nothing" check instead of `.not.toMatch()`;
  // see docs/mystic_auth/testing/overview.md on why this repo avoids that chain.
  it.each(languages)('renders %s with no unresolved interpolation placeholders', async (lang) => {
    await i18next.changeLanguage(lang);
    const { container: privacyContainer } = renderPage(<PrivacyPolicyPage />);
    expect(privacyContainer.textContent?.match(/{{\s*\w+\s*}}/)).toBeNull();

    const { container: termsContainer } = renderPage(<TermsOfServicePage />);
    expect(termsContainer.textContent?.match(/{{\s*\w+\s*}}/)).toBeNull();
  });
});
