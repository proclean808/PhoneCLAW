export const metadata = {
  title: "PhoneCLAW D0 console",
  description: "Documentation and sanitized observability for PhoneCLAW DeX Shell D0.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "ui-sans-serif, system-ui", margin: 0, padding: "2rem", lineHeight: 1.6 }}>
        <header style={{ marginBottom: "2rem" }}>
          <strong>PhoneCLAW D0 console</strong>
          <nav style={{ display: "flex", gap: "1rem", marginTop: "0.5rem", flexWrap: "wrap" }}>
            <a href="/">Status</a>
            <a href="/architecture">Architecture</a>
            <a href="/contracts">Contracts</a>
            <a href="/verification">Verification</a>
            <a href="/security">Security</a>
          </nav>
          <p style={{ fontSize: "0.85rem", opacity: 0.75 }}>
            Companion surface only. No ledger, no device control, no capability approval.
          </p>
        </header>
        {children}
      </body>
    </html>
  );
}
