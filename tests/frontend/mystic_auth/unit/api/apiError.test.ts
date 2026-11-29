import { describe, it, expect, vi, afterEach } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';
import { extractApiErrorMessage, listErrorMessage, translateErrorCode } from '@/api/apiError';

function makeAxiosError(data: unknown): AxiosError {
  return new AxiosError('Request failed', undefined, undefined, undefined, {
    data,
    status: 400,
    statusText: 'Bad Request',
    headers: {},
    config: { headers: new AxiosHeaders() },
  });
}

describe('extractApiErrorMessage', () => {
  it('reads the { detail: string } shape', () => {
    expect(extractApiErrorMessage(makeAxiosError({ detail: 'Invalid credentials or account locked' }), 'fallback'))
      .toBe('Invalid credentials or account locked');
  });

  it('reads FastAPI\'s native { detail: string } shape (HTTPException)', () => {
    expect(extractApiErrorMessage(makeAxiosError({ detail: 'Password does not meet minimum strength requirements' }), 'fallback'))
      .toBe('Password does not meet minimum strength requirements');
  });

  it('ignores a legacy { error } body, since the backend no longer sends one', () => {
    expect(extractApiErrorMessage(makeAxiosError({ error: 'legacy' }), 'fallback')).toBe('fallback');
  });

  it('falls back when detail is a list of Pydantic validation errors, not a string', () => {
    expect(
      extractApiErrorMessage(
        makeAxiosError({ detail: [{ type: 'value_error', loc: ['body', 'email'], msg: 'bad email' }] }),
        'fallback'
      )
    ).toBe('fallback');
  });

  it('falls back for a non-axios error', () => {
    expect(extractApiErrorMessage(new Error('network down'), 'fallback')).toBe('fallback');
  });

  it('falls back when the response body has neither error nor detail', () => {
    expect(extractApiErrorMessage(makeAxiosError({ message: 'something else' }), 'fallback')).toBe('fallback');
  });

  describe('when code has no matching translations entry', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('still returns the raw English detail instead of a blank/broken message', () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});

      expect(
        extractApiErrorMessage(makeAxiosError({ detail: 'Some new error', code: 'SOME_UNMAPPED_CODE' }), 'fallback')
      ).toBe('Some new error');
    });

    it('logs a console.error so the missing translation is caught in development', () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

      extractApiErrorMessage(makeAxiosError({ detail: 'Some new error', code: 'SOME_UNMAPPED_CODE' }), 'fallback');

      expect(spy).toHaveBeenCalledWith(expect.stringContaining('SOME_UNMAPPED_CODE'));
    });
  });
});

describe('translateErrorCode', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('translates a known code', () => {
    expect(translateErrorCode('ACCOUNT_DEACTIVATED')).toBe('This account has been deactivated');
  });

  it('interpolates params into the translated message', () => {
    expect(translateErrorCode('POLICY_NAME_EXISTS', { policyName: 'billing-policy' })).toBe(
      "A policy named 'billing-policy' already exists"
    );
  });

  it('returns null (not a fallback string) for a non-string code', () => {
    expect(translateErrorCode(undefined)).toBeNull();
    expect(translateErrorCode(null)).toBeNull();
  });

  it('returns null and warns for a code with no matching translation entry', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(translateErrorCode('SOME_UNMAPPED_CODE')).toBeNull();

    expect(spy).toHaveBeenCalledWith(expect.stringContaining('SOME_UNMAPPED_CODE'));
  });
});

describe('listErrorMessage', () => {
  const withStatus = (status: number) =>
    new AxiosError('Request failed', undefined, undefined, undefined, {
      data: {}, status, statusText: '', headers: {}, config: { headers: new AxiosHeaders() },
    });

  it('explains a rate limit instead of leaving the generic table message', () => {
    expect(listErrorMessage(withStatus(429), 'forbidden text')).toBe('Too many requests. Wait a minute, then try again.');
  });

  it('keeps the caller\'s 403 text and stays silent for other failures', () => {
    expect(listErrorMessage(withStatus(403), 'forbidden text')).toBe('forbidden text');
    expect(listErrorMessage(withStatus(403))).toBeUndefined();
    expect(listErrorMessage(withStatus(500), 'forbidden text')).toBeUndefined();
  });
});
