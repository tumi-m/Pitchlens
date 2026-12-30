'use client';
import { useEffect, useState, useSyncExternalStore, type MouseEvent } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { motion } from 'framer-motion';
import { Film, LayoutDashboard, Upload, LogOut, Moon, Sun, Menu, X } from 'lucide-react';
import { useAuthContext } from '@/components/auth/AuthProvider';
import { useTheme } from '@/components/ui/ThemeProvider';
import { AuthModal } from '@/components/auth/AuthModal';
import { logout } from '@/lib/firebase/auth';
import { cn } from '@/lib/utils/cn';
import toast from 'react-hot-toast';
import { currentUpload, dismissUpload, inFlight, subscribeUploads, uploadsVersion } from '@/lib/review/uploadStore';
import { percentLabel } from '@/lib/review/uploadProgress';
import { LEAVING } from '@/lib/reel/reel';

/** An upload of this tab, followed while the upload page is left for another page. */
function UploadStatus({ pathname }: { pathname: string }) {
  useSyncExternalStore(subscribeUploads, uploadsVersion, () => 0);
  const upload = currentUpload();
  const report = upload?.state === 'started' && upload.left && upload.jobId ? `/vision/${upload.jobId}` : null;
  // Opening the report (from here or elsewhere) is what this link was for.
  useEffect(() => {
    if (upload && report && pathname === report) dismissUpload(upload);
  }, [upload, report, pathname]);
  if (!upload) return null;
  const chip = 'text-xs font-medium px-2.5 py-1.5 rounded-lg border whitespace-nowrap';
  if (inFlight(upload)) {
    // The upload page shows the upload itself.
    if (pathname === '/upload') return null;
    return (
      <Link href="/upload" className={cn(chip, 'border-pitch-green/40 text-pitch-green')} data-testid="nav-upload">
        Uploading {upload.totalBytes > 0 ? percentLabel(upload.sentBytes, upload.totalBytes) : '0%'}
      </Link>
    );
  }
  if (report)
    return (
      <Link href={report} onClick={() => dismissUpload(upload)} className={cn(chip, 'border-pitch-green/40 text-pitch-green')} data-testid="nav-upload">
        Analysis started · open report
      </Link>
    );
  if (upload.state === 'failed' && upload.left && pathname !== '/upload')
    return (
      <Link href="/upload" className={cn(chip, 'border-amber-400/40 text-amber-200')} data-testid="nav-upload">
        Upload stopped
      </Link>
    );
  return null;
}

const navLinks = [
  { href: '/reel', label: 'New match', icon: Film },
  { href: '/upload', label: 'Player tracking', icon: Upload },
  { href: '/dashboard', label: 'Your matches', icon: LayoutDashboard },
];

export function Navbar() {
  const { user } = useAuthContext();
  const { theme, toggleTheme } = useTheme();
  const pathname = usePathname();
  const router = useRouter();
  const [authOpen, setAuthOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  // A match that is open or being watched has its say first.
  const leave = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return; // opens beside it
    const href = e.currentTarget.getAttribute('href');
    if (!window.dispatchEvent(new CustomEvent(LEAVING, { cancelable: true, detail: href }))) e.preventDefault();
  };

  const handleLogout = async () => {
    await logout();
    toast.success('Signed out successfully');
    router.push('/');
  };

  return (
    <>
      <header className="fixed top-0 left-0 right-0 z-30 border-b border-pitch-indigo-soft/20 bg-pitch-black/80 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5 group" onClick={leave}>
            <div className="w-8 h-8 bg-pitch-green/20 border border-pitch-green/40 rounded-lg
              flex items-center justify-center group-hover:bg-pitch-green/30 transition-colors">
              <span className="text-sm">⚽</span>
            </div>
            <span className="font-bold text-lg tracking-tight text-pitch-white">Pitchlens</span>
          </Link>

          {/* Desktop nav */}
          <nav className="hidden md:flex items-center gap-1">
            {navLinks.map(({ href, label, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                onClick={leave}
                className={cn(
                  'flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all',
                  pathname.startsWith(href)
                    ? 'bg-pitch-indigo-soft/30 text-pitch-white'
                    : 'text-pitch-muted hover:text-pitch-white hover:bg-pitch-indigo-deep'
                )}
              >
                <Icon size={16} />
                {label}
              </Link>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            <UploadStatus pathname={pathname} />
            {!process.env.NEXT_PUBLIC_FIREBASE_API_KEY ? <span className="text-xs text-pitch-muted hidden md:block">No sign-in needed</span> : user ? (
              <div className="hidden md:flex items-center gap-2">
                <div className="w-8 h-8 rounded-full bg-pitch-indigo-soft flex items-center justify-center text-xs font-bold text-pitch-white overflow-hidden">
                  {user.photoURL
                    ? <img src={user.photoURL} alt="avatar" className="w-full h-full object-cover" />
                    : (user.email?.[0] ?? 'U').toUpperCase()}
                </div>
                <button aria-label="Sign out" onClick={handleLogout} className="pitch-button-ghost text-sm">
                  <LogOut size={16} />
                </button>
              </div>
            ) : (
              <button onClick={() => setAuthOpen(true)} className="pitch-button-primary hidden md:flex text-sm px-4 py-2">
                Sign In
              </button>
            )}

            <button
              className="md:hidden p-2 text-pitch-muted hover:text-pitch-white"
              onClick={() => setMobileOpen(!mobileOpen)}
              aria-label="Toggle mobile menu"
            >
              {mobileOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>
        </div>

        {/* Mobile menu */}
        {mobileOpen && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="md:hidden border-t border-pitch-indigo-soft/20 bg-pitch-black/95 px-4 py-3 space-y-1"
          >
            {navLinks.map(({ href, label, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                onClick={(e) => { setMobileOpen(false); leave(e); }}
                className="flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm text-pitch-muted hover:text-pitch-white hover:bg-pitch-indigo-deep transition-all"
              >
                <Icon size={16} />
                {label}
              </Link>
            ))}
            {!process.env.NEXT_PUBLIC_FIREBASE_API_KEY ? null : user
              ? <button onClick={handleLogout} className="flex items-center gap-2 px-3 py-2.5 text-sm text-pitch-muted hover:text-pitch-white w-full">
                  <LogOut size={16} /> Sign Out
                </button>
              : <button onClick={() => { setAuthOpen(true); setMobileOpen(false); }} className="pitch-button-primary w-full mt-2">
                  Sign In
                </button>
            }
          </motion.div>
        )}
      </header>

      <AuthModal isOpen={authOpen} onClose={() => setAuthOpen(false)} />
    </>
  );
}
