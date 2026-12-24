import type { MouseEvent } from 'react';
import { Github, Globe, Instagram } from 'lucide-react';
import { RedditBrandIcon, ThreadsBrandIcon, XBrandIcon } from './BrandIcons.tsx';
import { RevealSection } from './RevealSection.tsx';

export type AppRoute =
  | '/'
  | '/api-tester'
  | '/about'
  | '/faq'
  | '/terms'
  | '/privacy'
  | '/login'
  | '/signup';

/**
 * Single config object for all external social and portfolio links.
 * Reused across the Footer and About / Legal pages so URLs only live in one place.
 */
export const SOCIAL_LINKS = {
  website: 'https://siddharthproduction.vercel.app/',
  github: 'https://github.com/siddharth2580',
  instagram: 'https://www.instagram.com/thesiddharth.in/',
  x: 'https://x.com/siddharth_in',
  threads: 'https://www.threads.com/@thesiddharth.in',
  reddit: 'https://www.reddit.com/user/siddharthsharma01/',
} as const;

export type ExploreHref =
  | AppRoute
  | '/#predict'
  | '/#leaderboard'
  | '/#chat'
  | '/#ask'
  | '#';

interface ExploreItem {
  label: string;
  href: ExploreHref;
  /** Toggle to `true` when the feature launches to make the link clickable. */
  enabled: boolean;
}

const MATCH_CENTRE_ITEMS: ExploreItem[] = [
  { label: 'Live Match', href: '/', enabled: true },
  { label: 'Predictions', href: '/#predict', enabled: true },
  { label: 'Leaderboard', href: '/#leaderboard', enabled: true },
  { label: 'Chat', href: '/#chat', enabled: false },
  { label: 'Ask the Match', href: '/#ask', enabled: false },
];

const ABOUT_LEGAL_ITEMS: { label: string; href: AppRoute }[] = [
  { label: 'About', href: '/about' },
  { label: 'FAQ', href: '/faq' },
  { label: 'Terms & Conditions', href: '/terms' },
  { label: 'Privacy Policy', href: '/privacy' },
];

export const CONNECT_ITEMS = [
  { label: 'Website', href: SOCIAL_LINKS.website, icon: Globe },
  { label: 'GitHub', href: SOCIAL_LINKS.github, icon: Github },
  { label: 'Instagram', href: SOCIAL_LINKS.instagram, icon: Instagram },
  { label: 'Reddit', href: SOCIAL_LINKS.reddit, icon: RedditBrandIcon },
  { label: 'Threads', href: SOCIAL_LINKS.threads, icon: ThreadsBrandIcon },
  { label: 'X (Twitter)', href: SOCIAL_LINKS.x, icon: XBrandIcon },
] as const;

interface FooterProps {
  onNavigate: (target: AppRoute | '/#predict' | '/#leaderboard') => (event: MouseEvent<HTMLAnchorElement>) => void;
}

/**
 * Full-width 4-column dark product footer rendered below page content on every route.
 * Fades gently into view once on scroll via RevealSection.
 */
export function Footer({ onNavigate }: FooterProps) {
  return (
    <footer className="w-full shrink-0 bg-header border-t border-line mt-8">
      <RevealSection className="w-full px-4 sm:px-6 lg:px-8 pt-8 sm:pt-10 pb-8">
        {/* 4-column footer grid (single column left-aligned on mobile, wider brand column on desktop) */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr] gap-8 lg:gap-10 text-left">
          {/* Column 1: Brand & description */}
          <div className="max-w-md min-w-0">
            <p className="text-base font-bold tracking-tight text-ink">Krikbuzz Live</p>
            <p className="mt-3 text-sm leading-relaxed text-ink-muted break-words">
              Krikbuzz Live is a product of Siddharth Productions. A live cricket match centre with
              real-time ball-by-ball updates, predictions, chat and AI commentary.
            </p>
          </div>

          {/* Column 2: Match Centre links (upcoming items controlled by the `enabled` flag) */}
          <div className="min-w-0">
            <h2 className="text-xs font-bold uppercase tracking-wider text-ink">MATCH CENTRE</h2>
            <ul className="mt-2.5 sm:mt-3.5 space-y-0.5 sm:space-y-2.5 text-sm">
              {MATCH_CENTRE_ITEMS.map((item) => (
                <li key={item.label}>
                  {item.enabled &&
                  item.href !== '#' &&
                  item.href !== '/#chat' &&
                  item.href !== '/#ask' ? (
                    <a
                      href={item.href}
                      onClick={onNavigate(item.href)}
                      className="min-h-[44px] md:min-h-0 inline-flex items-center text-ink-muted hover:text-ink transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
                    >
                      {item.label}
                    </a>
                  ) : (
                    <span className="min-h-[44px] md:min-h-0 inline-flex items-center gap-2 text-ink-muted/65 cursor-default select-none">
                      <span>{item.label}</span>
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-surface-raised text-ink-muted border border-line">
                        Soon
                      </span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>

          {/* Column 3: About & Legal links (client-side routed) */}
          <div className="min-w-0">
            <h2 className="text-xs font-bold uppercase tracking-wider text-ink">ABOUT &amp; LEGAL</h2>
            <ul className="mt-2.5 sm:mt-3.5 space-y-0.5 sm:space-y-2.5 text-sm">
              {ABOUT_LEGAL_ITEMS.map((item) => (
                <li key={item.label}>
                  <a
                    href={item.href}
                    onClick={onNavigate(item.href)}
                    className="min-h-[44px] md:min-h-0 inline-flex items-center text-ink-muted hover:text-ink transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>

          {/* Column 4: Connect links (2-column grid on mobile, vertical list on desktop) */}
          <div className="min-w-0">
            <h2 className="text-xs font-bold uppercase tracking-wider text-ink">CONNECT</h2>
            <ul className="mt-2.5 sm:mt-3.5 grid grid-cols-2 md:grid-cols-1 gap-x-4 gap-y-0.5 md:gap-y-2.5 text-sm">
              {CONNECT_ITEMS.map(({ label, href, icon: Icon }) => (
                <li key={label} className="min-w-0">
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[44px] md:min-h-0 inline-flex items-center gap-2.5 text-ink-muted hover:text-ink transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded whitespace-nowrap"
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{label}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* Thin divider + copyright & feedback row */}
        <div className="mt-8 sm:mt-9 pt-5 border-t border-line flex flex-col md:flex-row md:items-center justify-between gap-2.5 text-xs text-ink-muted text-left">
          <p>© 2026 Siddharth Productions. All rights reserved.</p>
          <p>Want to connect or share feedback? Reach out on social media.</p>
        </div>

        {/* Centered production sign-off (sized so it stays on one line even at 360px) */}
        <div className="mt-7 sm:mt-8 text-center">
          <p className="text-sm min-[400px]:text-base sm:text-2xl font-medium text-ink-muted tracking-[0.16em] sm:tracking-[0.26em] whitespace-nowrap">
            A Siddharth Production
          </p>
        </div>
      </RevealSection>
    </footer>
  );
}
