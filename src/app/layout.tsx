import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';

import './globals.css';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Kira Admin Studio',
  description: 'Private source catalog and tutorial administration workspace for Kira.',
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  // Opt into per-request dynamic rendering so Next.js binds the nonce from src/proxy.ts.
  await headers();
  return <html lang="en"><body>{children}</body></html>;
}
