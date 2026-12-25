import Link from 'next/link';

import { EmptyState } from '@/components/ui';

export default function NotFound() {
  return (
    <main className="boot-screen">
      <div className="brand-mark">K</div>
      <section className="panel not-found-panel">
        <EmptyState
          icon="audit"
          title="Page not found"
          copy="This route does not exist in Kira Admin Studio. Return to the workspace to continue."
          action={<Link className="button button-primary" href="/">Return to studio</Link>}
        />
      </section>
    </main>
  );
}
