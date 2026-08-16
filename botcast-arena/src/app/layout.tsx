import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'BotCast Arena — AI Team Sports',
  description:
    'Platformula.ONE control plane for BotCast Arena: authoritative episodes, deterministic floor control, and an append-only evidence ledger.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="shell">
          <header className="masthead">
            <h1>BotCast Arena</h1>
            <span className="sub">AI Team Sports · Platformula.ONE</span>
            <nav className="nav">
              <a href="/">Arena</a>
              <a href="/status">Module status</a>
              <a href="/api/contracts">Contracts</a>
              <a href="/api/health">Health</a>
            </nav>
          </header>
          {children}
        </div>
      </body>
    </html>
  );
}
