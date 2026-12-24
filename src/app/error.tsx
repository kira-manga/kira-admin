'use client';

import { useEffect } from 'react';

import { Button, EmptyState } from '@/components/ui';

export default function AdminErrorBoundary({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('Admin Studio render error.', { name: error.name, digest: error.digest });
  }, [error]);

  return (
    <main className="boot-screen">
      <div className="brand-mark">K</div>
      <section className="panel" role="alert">
        <EmptyState
          icon="audit"
          title="Something went wrong"
          copy="An unexpected rendering error interrupted this view. Retry to recover without losing your signed-in session."
          action={<Button type="button" tone="primary" icon="restore" onClick={() => reset()}>Try again</Button>}
        />
      </section>
    </main>
  );
}
