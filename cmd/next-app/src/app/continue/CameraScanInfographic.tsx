import type { JSX, ReactNode } from 'react';
import QRCode from 'qrcode';

const NAVY = '#10193b';
const NIGHT = '#030b2a';
const SUN = '#fff174';

/** The QR drawing area inside the third phone, in SVG units. */
const QR = { x: 24, y: 62, size: 72 } as const;

/** A real code for the home page, with enough error correction to carry the app icon in the middle. */
function qrPath(): { path: string; scale: number } {
  const { modules } = QRCode.create('https://gridsquirrel.app', { errorCorrectionLevel: 'H' });
  let path = '';
  for (let row = 0; row < modules.size; row++) {
    for (let col = 0; col < modules.size; col++) {
      if (modules.get(row, col)) path += `M${col} ${row}h1v1h-1z`;
    }
  }
  return { path, scale: QR.size / modules.size };
}

const qr = qrPath();

/** Horizon blue to violet in light mode, Voltage violet to magenta in dark mode. */
function Phone({ id, children }: { id: string; children: ReactNode }): JSX.Element {
  return (
    <svg viewBox="0 0 120 236" className="h-auto w-full max-w-28" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0" className="[stop-color:#108bd9] dark:[stop-color:#311364]" />
          <stop offset="1" className="[stop-color:#842bd8] dark:[stop-color:#c026b4]" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="118" height="234" rx="23" fill={NAVY} className="stroke-white/70 dark:stroke-[#43dfff]/60" strokeWidth="1.5" />
      <rect x="6" y="6" width="108" height="224" rx="18" fill={`url(#${id})`} />
      {children}
      <rect x="44" y="12" width="32" height="9" rx="4.5" fill={NIGHT} />
    </svg>
  );
}

function Dock(): JSX.Element {
  return (
    <g fill="#fff">
      <rect x="12" y="192" width="96" height="31" rx="12" opacity="0.22" />
      {[19, 41, 63, 85].map(x => <rect key={x} x={x} y="199" width="16" height="16" rx="4.5" opacity="0.6" />)}
    </g>
  );
}

function SwipeUp(): JSX.Element {
  return (
    <Phone id="scan-step-swipe">
      <Dock />
      <g fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M60 130V84M42 101l18-18 18 18" />
        <path d="M60 145v.01M60 160v.01M60 175v.01" />
      </g>
    </Phone>
  );
}

function OpenCamera(): JSX.Element {
  return (
    <Phone id="scan-step-camera">
      <g fill="#fff" opacity="0.4">
        {[34, 60, 134, 160].map(y => [19, 41, 63, 85].map(x => (
          <rect key={`${x}-${y}`} x={x} y={y} width="16" height="16" rx="4.5" />
        )))}
      </g>
      <Dock />
      <circle cx="60" cy="105" r="30" fill={SUN} opacity="0.3" />
      <rect x="38" y="83" width="44" height="44" rx="12" fill="#fff" stroke={SUN} strokeWidth="4" />
      <path d="M53 95l2.5-4h9l2.5 4h5a3 3 0 0 1 3 3v15a3 3 0 0 1-3 3H48a3 3 0 0 1-3-3V98a3 3 0 0 1 3-3z" fill={NAVY} />
      <circle cx="60" cy="105" r="6.5" fill="none" stroke="#fff" strokeWidth="2.5" />
    </Phone>
  );
}

function ScanCode(): JSX.Element {
  const icon = { x: QR.x + QR.size / 2 - 10, y: QR.y + QR.size / 2 - 10, width: 20, height: 20 };
  return (
    <Phone id="scan-step-code">
      <rect x="6" y="6" width="108" height="224" rx="18" fill={NIGHT} />
      <rect x="6" y="38" width="108" height="120" fill="#fff" />
      <path d={qr.path} transform={`translate(${QR.x} ${QR.y}) scale(${qr.scale})`} fill={NAVY} shapeRendering="crispEdges" />
      <rect x={icon.x - 2} y={icon.y - 2} width="24" height="24" rx="6" fill="#fff" />
      <image href="/brand/icon-light.png" {...icon} className="dark:hidden" />
      <image href="/brand/icon-dark.png" {...icon} className="hidden dark:inline" />
      <path
        d="M16 66V60a6 6 0 0 1 6-6h6M92 54h6a6 6 0 0 1 6 6v6M104 130v6a6 6 0 0 1-6 6h-6M28 142h-6a6 6 0 0 1-6-6v-6"
        fill="none" stroke="#108bd9" strokeWidth="3.5" strokeLinecap="round"
      />
      <circle cx="60" cy="192" r="17" fill="none" stroke="#fff" strokeWidth="3" />
      <circle cx="60" cy="192" r="12.5" fill="#fff" />
    </Phone>
  );
}

const steps: { caption: string; Art: () => JSX.Element }[] = [
  { caption: 'Swipe up to go home', Art: SwipeUp },
  { caption: 'Open the Camera app', Art: OpenCamera },
  { caption: 'Point it at the QR code', Art: ScanCode },
];

/**
 * How to scan again with the iPhone Camera app, for the /continue page. Vector art in the brand
 * palettes: Horizon in light mode, Voltage in dark mode. The captions carry the meaning, so the
 * drawings are hidden from screen readers.
 */
export function CameraScanInfographic(): JSX.Element {
  return (
    <div className="mx-auto w-full max-w-md overflow-hidden rounded-xl bg-linear-to-b from-[#92d9ff] to-[#e7d8ff] text-[#10193b] dark:from-[#030b2a] dark:to-[#311364] dark:text-white">
      <ol role="list" className="grid list-none grid-cols-3 gap-3 px-3 py-5 sm:gap-6 sm:px-6">
        {steps.map(({ caption, Art }, index) => (
          <li key={caption} className="flex flex-col items-center gap-3 text-center text-xs font-medium text-balance sm:text-sm">
            <Art />
            <span><span className="sr-only">Step {index + 1}: </span>{caption}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
