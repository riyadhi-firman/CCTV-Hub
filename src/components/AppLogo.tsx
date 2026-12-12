import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { cn } from '@/src/lib/utils';

interface AppLogoProps {
  logoDataUrl?: string | null;
  appName?: string;
  accentColor?: string;
  className?: string;
}

export function AppLogo({
  logoDataUrl,
  appName = 'CCTV Hub',
  accentColor = '#3B82F6',
  className,
}: AppLogoProps) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [logoDataUrl]);

  if (logoDataUrl && !imgError) {
    return (
      <img
        src={logoDataUrl}
        alt={appName}
        referrerPolicy="no-referrer"
        onError={() => setImgError(true)}
        className={cn('h-7 w-7 rounded object-contain shrink-0 bg-slate-900/60', className)}
      />
    );
  }

  return (
    <ShieldCheck
      className={cn('h-5 w-5 shrink-0', className)}
      style={{ color: accentColor || '#3B82F6' }}
      aria-hidden="true"
    />
  );
}
