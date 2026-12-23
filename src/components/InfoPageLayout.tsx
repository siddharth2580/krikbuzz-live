import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowUp, ChevronDown } from 'lucide-react';
import { CONNECT_ITEMS } from './Footer.tsx';
import { RevealSection } from './RevealSection.tsx';

export interface InfoSection {
  id: string;
  title: string;
  content: ReactNode;
}

interface InfoPageLayoutProps {
  title: string;
  intro: string;
  lastUpdated?: string;
  sections: InfoSection[];
}

/**
 * Shared full-width editorial layout for /about, /terms, and /privacy.
 * - Full-width hero banner at top with "Back to Live Match", title, intro, and date.
 * - Desktop (lg+): 25% sticky "On this page" table of contents + 75% content card.
 * - Mobile/tablet: compact collapsible "On this page" menu above the content card.
 * - Highlights the section currently in view via IntersectionObserver.
 */
export function InfoPageLayout({
  title,
  intro,
  lastUpdated = 'Last updated: December 2026',
  sections,
}: InfoPageLayoutProps) {
  const [activeId, setActiveId] = useState<string>(sections[0]?.id ?? '');
  const [mobileTocOpen, setMobileTocOpen] = useState(false);

  // Track which numbered section is currently in view to highlight the active sidebar link.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || sections.length === 0) return;

    const elements = sections
      .map((section) => document.getElementById(section.id))
      .filter((el): el is HTMLElement => el !== null);

    if (elements.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);

        if (visible[0]?.target.id) {
          setActiveId(visible[0].target.id);
        }
      },
      // Offset top by sticky header height (~80px) so the heading entering the reading zone wins.
      { rootMargin: '-96px 0px -60% 0px', threshold: [0, 0.25, 0.5] },
    );

    for (const el of elements) {
      observer.observe(el);
    }

    return () => observer.disconnect();
  }, [sections]);

  const handleBackToMatch = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    window.history.pushState({}, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  const handleTocClick = (id: string) => (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    const target = document.getElementById(id);
    if (!target) return;
    setActiveId(id);
    setMobileTocOpen(false);
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.history.replaceState(null, '', `#${id}`);
  };

  const handleBackToTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <main className="w-full min-w-0 px-4 sm:px-6 lg:px-8 py-4 sm:py-6 lg:py-8 space-y-5 sm:space-y-6 lg:space-y-8">
      {/* Full-width hero banner (compact on mobile) */}
      <header className="w-full bg-surface border border-line rounded-2xl px-4 py-5 sm:px-8 sm:py-9 lg:px-10 lg:py-10">
        <a
          href="/"
          onClick={handleBackToMatch}
          className="min-h-[44px] inline-flex items-center gap-2 text-xs sm:text-sm font-medium text-ink-muted hover:text-ink transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
        >
          <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Back to Live Match</span>
        </a>

        <h1 className="mt-2 sm:mt-4 text-2xl sm:text-3xl lg:text-4xl font-bold tracking-tight text-ink text-balance break-words">
          {title}
        </h1>
        <p className="mt-2.5 sm:mt-3 text-base sm:text-lg leading-relaxed text-ink-secondary max-w-4xl break-words">
          {intro}
        </p>
        <p className="mt-3 sm:mt-4 text-xs font-mono text-ink-muted">{lastUpdated}</p>
      </header>

      {/* Mobile & tablet collapsible "On this page" box */}
      <div className="lg:hidden bg-surface border border-line rounded-2xl overflow-hidden">
        <button
          type="button"
          onClick={() => setMobileTocOpen((prev) => !prev)}
          aria-expanded={mobileTocOpen}
          className="w-full min-h-[48px] px-4 sm:px-5 py-3 flex items-center justify-between gap-3 text-sm font-semibold text-ink hover:bg-surface-subtle transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          <span>On this page</span>
          <ChevronDown
            className={`w-4 h-4 text-ink-muted transition-transform duration-200 ${
              mobileTocOpen ? 'rotate-180' : ''
            }`}
            aria-hidden="true"
          />
        </button>

        {mobileTocOpen ? (
          <nav
            aria-label="On this page"
            className="px-4 pb-4 pt-1 border-t border-line"
          >
            <ol className="space-y-1 text-sm">
              {sections.map((section, index) => {
                const isActive = activeId === section.id;
                return (
                  <li key={section.id}>
                    <a
                      href={`#${section.id}`}
                      onClick={handleTocClick(section.id)}
                      className={`min-h-[44px] flex items-center gap-2.5 px-3 py-2 rounded-lg transition-colors duration-150 ${
                        isActive
                          ? 'bg-surface-raised text-ink font-medium'
                          : 'text-ink-muted hover:text-ink hover:bg-surface-subtle'
                      }`}
                    >
                      <span className="font-mono text-xs text-accent-text tabular-nums shrink-0">
                        {index + 1}.
                      </span>
                      <span className="truncate">{section.title}</span>
                    </a>
                  </li>
                );
              })}
            </ol>
          </nav>
        ) : null}
      </div>

      {/* Desktop two-column split: ~25% sticky sidebar + ~75% full-column content card */}
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_3fr] gap-6 lg:gap-8 lg:items-start">
        {/* Left column (~25%): sticky "On this page" table of contents */}
        <aside className="hidden lg:block lg:sticky lg:top-24 lg:self-start lg:h-fit min-w-0">
          <div className="h-fit bg-surface border border-line rounded-2xl p-5">
            <h2 className="text-xs font-bold uppercase tracking-wider text-ink-muted px-2.5">
              On this page
            </h2>
            <nav aria-label="On this page" className="mt-3">
              <ol className="space-y-1 text-sm">
                {sections.map((section, index) => {
                  const isActive = activeId === section.id;
                  return (
                    <li key={section.id}>
                      <a
                        href={`#${section.id}`}
                        onClick={handleTocClick(section.id)}
                        aria-current={isActive ? 'location' : undefined}
                        className={`flex items-baseline gap-2.5 px-2.5 py-2 rounded-lg transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                          isActive
                            ? 'bg-surface-raised text-ink font-medium'
                            : 'text-ink-muted hover:text-ink hover:bg-surface-subtle'
                        }`}
                      >
                        <span
                          className={`font-mono text-xs tabular-nums shrink-0 ${
                            isActive ? 'text-status-live' : 'text-ink-muted'
                          }`}
                        >
                          {index + 1}.
                        </span>
                        <span className="leading-snug">{section.title}</span>
                      </a>
                    </li>
                  );
                })}
              </ol>
            </nav>
          </div>
        </aside>

        {/* Right column (~75%): large content card spanning the full column width */}
        <article className="min-w-0 w-full bg-surface border border-line rounded-2xl p-4 sm:p-8 lg:p-10">
          <div className="divide-y divide-line">
            {sections.map((section, index) => (
              <RevealSection
                key={section.id}
                className={index === 0 ? 'pb-6 sm:pb-8' : 'py-6 sm:py-8'}
              >
                <section
                  id={section.id}
                  className="scroll-mt-20 lg:scroll-mt-24 space-y-3"
                >
                  <h2 className="text-lg sm:text-xl lg:text-2xl font-semibold tracking-tight text-ink break-words">
                    <span className="text-accent-text font-mono text-base sm:text-lg lg:text-xl mr-2 tabular-nums">
                      {index + 1}.
                    </span>
                    {section.title}
                  </h2>
                  {/* Comfortable max-w-4xl measure inside the full-column card */}
                  <div className="max-w-4xl space-y-3 text-base sm:text-[17px] leading-relaxed text-ink-secondary break-words">
                    {section.content}
                  </div>
                </section>
              </RevealSection>
            ))}
          </div>

          {/* Bottom bar with Back to Live Match & Back to top actions */}
          <div className="mt-4 pt-5 sm:pt-6 border-t border-line flex flex-wrap items-center justify-between gap-3 sm:gap-4">
            <a
              href="/"
              onClick={handleBackToMatch}
              className="min-h-[44px] inline-flex items-center gap-2 text-sm font-medium text-ink-muted hover:text-ink transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Back to Live Match</span>
            </a>

            <button
              type="button"
              onClick={handleBackToTop}
              className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-medium text-ink bg-surface-raised hover:bg-line-strong border border-line-strong rounded-lg transition-all duration-150 active:scale-[0.98] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <ArrowUp className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Back to top</span>
            </button>
          </div>
        </article>
      </div>
    </main>
  );
}

/**
 * Reusable social contact links list for Terms, Privacy, and About pages.
 */
export function SocialContactLinks() {
  return (
    <ul className="mt-3 grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1 sm:gap-2.5 text-sm sm:text-[15px]">
      {CONNECT_ITEMS.map(({ label, href, icon: Icon }) => (
        <li key={label} className="min-w-0">
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-2.5 text-accent-text hover:text-ink transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded whitespace-nowrap"
          >
            <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{label}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
