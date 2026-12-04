import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Aura Platform — Governed AI & Evidence',
  description: 'Multi-tenant TypeScript Modular Monolith for Aura, Venus Evidence, and Data Foundry.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif', background: '#0b0e14', color: '#e6edf3' }}>
        {children}
      </body>
    </html>
  );
}
