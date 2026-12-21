import { useEffect, useState } from 'react';
import App from './App';
import { SampleGateProvider } from './components/SampleGate';
import { Button } from './components/ui/Button';
import { PosterHeading } from './components/ui/PosterHeading';
import { PostIt } from './components/ui/PostIt';
import { meApi, setApiCacheUserScope } from './services/lineupApi';
import { activateSample, startMode, type Start } from './services/sampleMode';
import { nextQuotaResetLabels } from './shared/quotaReset';

const QUOTA_CACHE_KEY = 'stubsets:db_quota_until';
const QUOTA_CACHE_MS = 5 * 60 * 1000;

function readCachedQuotaNotice(): string | null {
  try {
    const raw = window.sessionStorage.getItem(QUOTA_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { until?: number; message?: string };
    if (typeof parsed.until === 'number' && parsed.until > Date.now() && typeof parsed.message === 'string') {
      return parsed.message;
    }
    window.sessionStorage.removeItem(QUOTA_CACHE_KEY);
  } catch {
    // Ignore storage errors (private mode, etc.).
  }
  return null;
}

function writeCachedQuotaNotice(message: string): void {
  try {
    window.sessionStorage.setItem(QUOTA_CACHE_KEY, JSON.stringify({ until: Date.now() + QUOTA_CACHE_MS, message }));
  } catch {
    // Ignore storage errors.
  }
}

function clearCachedQuotaNotice(): void {
  try {
    window.sessionStorage.removeItem(QUOTA_CACHE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

// Decides the mode before the app draws anything: the archive, sample mode, or
// an error screen. The app's first data call is only made after this settles.
type Boot = { phase: 'checking' } | { phase: 'error'; message: string; code?: string } | { phase: 'ready'; start: Start };

export function Boot() {
  const [boot, setBoot] = useState<Boot>({ phase: 'checking' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    const path = window.location.pathname;
    if (path !== '/demo' && path !== '/demo/') {
      const cached = readCachedQuotaNotice();
      if (cached) {
        setBoot({ phase: 'error', message: cached, code: 'db_quota_exceeded' });
        return;
      }
    }
    setBoot({ phase: 'checking' });
    startMode(path, () => meApi.get())
      .then(async (start) => {
        if (start.kind === 'error') {
          setApiCacheUserScope(null);
          if (start.code === 'db_quota_exceeded') writeCachedQuotaNotice(start.message);
          if (live) setBoot({ phase: 'error', message: start.message, code: start.code });
          return;
        }
        clearCachedQuotaNotice();
        if (start.kind === 'member') {
          setApiCacheUserScope(start.me.email ? `member:${start.me.email}` : `role:${start.me.role}`);
        } else {
          setApiCacheUserScope(null);
          await activateSample(start);
        }
        if (live) setBoot({ phase: 'ready', start });
      })
      .catch((err: unknown) => {
        if (live) setBoot({ phase: 'error', message: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      live = false;
    };
  }, [attempt]);

  if (boot.phase === 'checking') return <p className="p-6 text-sm text-text-muted">Loading…</p>;
  if (boot.phase === 'error') {
    if (boot.code === 'db_quota_exceeded') {
      const reset = nextQuotaResetLabels();
      return (
        <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-5 px-4 text-text">
          <PosterHeading as={1} size="lg" second="paused.">
            StubSets is temporarily
          </PosterHeading>
          <PostIt tone="paper" title={`Temporarily down until ${reset.short}`}>
            <p>
              Our database hit its monthly bandwidth limit, so StubSets is temporarily down until{' '}
              <strong>{reset.long}</strong>. Your archive and events are safe — nothing has been lost, and sample
              data is never shown in its place. Please return then.
            </p>
          </PostIt>
          <div className="flex flex-wrap gap-3">
            <Button
              variant="primary"
              onClick={() => {
                window.location.href = '/?public=1';
              }}
            >
              Back to StubSets home
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                clearCachedQuotaNotice();
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </Button>
          </div>
        </main>
      );
    }
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-4 text-text">
        <h1 className="font-display text-2xl font-normal">The server did not answer.</h1>
        <p className="text-sm text-text-muted">Nothing is shown until it does, so your archive is never swapped for sample data. ({boot.message})</p>
        <div>
          <Button variant="primary" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </div>
      </main>
    );
  }

  return (
    <SampleGateProvider>
      <App initialMe={boot.start.kind === 'member' ? boot.start.me : undefined} />
    </SampleGateProvider>
  );
}

