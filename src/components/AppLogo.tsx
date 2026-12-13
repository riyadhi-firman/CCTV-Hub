import { useEffect, useState } from 'react';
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
  accentColor = '#0EA5E9',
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
        className={cn('h-8 w-auto max-w-[160px] rounded object-contain shrink-0', className)}
      />
    );
  }

  const color = accentColor || '#0EA5E9';

  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={cn('h-7 w-7 shrink-0', className)}
      aria-hidden="true"
    >
      <rect
        x="2"
        y="2"
        width="28"
        height="28"
        rx="6"
        fill="#0B0E14"
        stroke={color}
        strokeOpacity="0.45"
        strokeWidth="1.5"
      />
      <path
        d="M7 11V8.5C7 7.67157 7.67157 7 8.5 7H11M21 7H23.5C24.3284 7 25 7.67157 25 8.5V11M25 21V23.5C25 24.3284 24.3284 25 23.5 25H21M11 25H8.5C7.67157 25 7 24.3284 7 23.5V21"
        stroke="#94A3B8"
        strokeOpacity="0.65"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="16" cy="16" r="5.5" stroke={color} strokeWidth="1.75" />
      <circle cx="16" cy="16" r="2.25" fill={color} />
      <circle cx="23.5" cy="8.5" r="1.5" fill="#10B981" />
    </svg>
  );
}
