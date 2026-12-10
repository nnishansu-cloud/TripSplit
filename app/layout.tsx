import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'TripSplit — Travel together. Split smarter.',
  description: 'Plan your trip, track spending and settle up with friends.',
  manifest: '/manifest.webmanifest',
  icons: { icon: '/mark.svg', apple: '/apple-touch-icon.png' },
  appleWebApp: { capable: true, statusBarStyle: 'default', title: 'TripSplit' }
};
export const viewport: Viewport = { themeColor: '#f8f7fc', width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
