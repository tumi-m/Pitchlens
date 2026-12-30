import type { Metadata, Viewport } from 'next';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './globals.css';
import { Toaster } from 'react-hot-toast';
import { AuthProvider } from '@/components/auth/AuthProvider';
import { AccessCodePrompt } from '@/components/vision/AccessCodePrompt';
import { PageGuard, PageRuns } from '@/components/ui/PageLoad';

export const metadata: Metadata = {
  title: { default: 'Pitchlens', template: '%s | Pitchlens' },
  description:
    'Turn your football match video into one short highlights video with the score, ready to share, or into a match report.',
  keywords: ['soccer analytics', 'five-a-side', 'football tracking'],
  openGraph: {
    title: 'Pitchlens',
    description:
      'Turn your football match video into one short highlights video with the score, ready to share, or into a match report.',
    type: 'website',
    siteName: 'Pitchlens',
  },
};

export const viewport: Viewport = {
  themeColor: '#0A0A0F',
  colorScheme: 'dark',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <PageGuard />
      </head>
      <body className="min-h-screen bg-pitch-black text-pitch-white">
          <AuthProvider>
            {children}
            <AccessCodePrompt />
            <PageRuns />
            <Toaster
              position="bottom-right"
              toastOptions={{
                style: {
                  background: '#1A1A4E',
                  color: '#F8F9FA',
                  border: '1px solid rgba(79,79,186,0.3)',
                  borderRadius: '12px',
                },
                success: { iconTheme: { primary: '#2ECC71', secondary: '#F8F9FA' } },
                error: { iconTheme: { primary: '#EF4444', secondary: '#F8F9FA' } },
              }}
            />
          </AuthProvider>
      </body>
    </html>
  );
}
