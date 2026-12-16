import type { ReactNode } from 'react';

// Small hand-drawn line icons (16px grid) for the navigation; inline SVG keeps them inside the CSP.
function Svg({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export const Icon = {
  logo: () => (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m3 3.5 5 9 5-9" />
    </svg>
  ),
  dashboard: () => <Svg><rect x="2" y="2" width="5" height="6" rx="1.2" /><rect x="9" y="2" width="5" height="3.5" rx="1.2" /><rect x="9" y="7.5" width="5" height="6.5" rx="1.2" /><rect x="2" y="10" width="5" height="4" rx="1.2" /></Svg>,
  subscribers: () => <Svg><path d="M2.5 14V6.5L8 2.5l5.5 4V14" /><path d="M6 14v-3.5h4V14" /><path d="M1.5 14h13" /></Svg>,
  billing: () => <Svg><path d="M3.5 1.8h9v12.4l-1.5-1-1.5 1-1.5-1-1.5 1-1.5-1-1.5 1Z" /><path d="M6 5.5h4M6 8h4M6 10.5h2" /></Svg>,
  plans: () => <Svg><path d="M8 1.8 14.2 5 8 8.2 1.8 5Z" /><path d="m1.8 8 6.2 3.2L14.2 8" /><path d="m1.8 11 6.2 3.2 6.2-3.2" /></Svg>,
  modules: () => <Svg><path d="M6.5 2.5h-4v4h4Z" /><path d="M13.5 9.5h-4v4h4Z" /><path d="M6.5 9.5h-4v4h4Z" /><circle cx="11.5" cy="4.5" r="2.2" /></Svg>,
  shield: () => <Svg><path d="M8 1.8 13 3.6v4.1c0 3-2.1 5.4-5 6.5-2.9-1.1-5-3.5-5-6.5V3.6Z" /><path d="m5.8 8 1.6 1.6L10.4 6.6" /></Svg>,
  audit: () => <Svg><circle cx="8" cy="8" r="6.2" /><path d="M8 4.6V8l2.2 1.4" /></Svg>,
  team: () => <Svg><circle cx="6" cy="5.5" r="2.5" /><path d="M1.8 13.5c.5-2.3 2.2-3.6 4.2-3.6s3.7 1.3 4.2 3.6" /><path d="M10.5 3.2a2.4 2.4 0 0 1 0 4.6M12 9.9c1.2.4 2 1.6 2.2 3.6" /></Svg>,
  signOut: () => <Svg><path d="M6 2.5H3.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1H6" /><path d="M10.5 11 13.5 8l-3-3M13.5 8H6" /></Svg>,
  back: () => <Svg><path d="M10 3.5 5.5 8l4.5 4.5" /></Svg>,
};
