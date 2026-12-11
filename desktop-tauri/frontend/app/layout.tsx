import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Vocal Remover, Subtitle & Stem Mixer — Desktop",
  description:
    "Aplikasi desktop lokal untuk hapus vokal, auto subtitle, pemisah 6 stem, live mixer, dan metronome.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="id" className="h-full antialiased dark" suppressHydrationWarning>
      <body className="min-h-full flex flex-col bg-zinc-950 text-zinc-100" suppressHydrationWarning>
        {children}
      </body>
    </html>
  );
}
