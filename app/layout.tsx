import type { Metadata, Viewport } from "next";
import "@fontsource/russo-one/400.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Backflip Rush",
  description: "Dodge oncoming traffic, backflip over cars, and survive as long as you can. Seeded levels you can replay and share.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0e141b",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
