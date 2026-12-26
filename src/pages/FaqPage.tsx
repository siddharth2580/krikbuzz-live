import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowUp, ChevronDown } from 'lucide-react';
import { SocialContactLinks } from '../components/InfoPageLayout.tsx';
import { RevealSection } from '../components/RevealSection.tsx';

interface FaqItem {
  id: string;
  question: string;
  answer: string;
}

interface FaqCategory {
  id: string;
  title: string;
  items: FaqItem[];
}

const FAQ_CATEGORIES: FaqCategory[] = [
  {
    id: 'getting-started',
    title: 'Getting started',
    items: [
      {
        id: 'what-is-krikbuzz-live',
        question: 'What is Krikbuzz Live?',
        answer:
          'Krikbuzz Live is a demo and educational real-time cricket match centre by Siddharth Productions. It combines a live scoreboard, ball-by-ball commentary feed, over predictions, a live leaderboard, real-time moderated chat, and Google Gemini AI features.',
      },
      {
        id: 'is-it-real-match-data',
        question: 'Is it real match data?',
        answer:
          'No. All matches are simulated by an automated ball simulator (always-live demo match with id "demo"). There is no real match data, no real money, and no betting.',
      },
      {
        id: 'do-i-need-an-account',
        question: 'Do I need an account?',
        answer:
          'You can view the live scoreboard, ball-by-ball feed, and leaderboard without logging in. To submit predictions, send chat messages, or use Ask the Match, you need to sign up with your name, email, and password. Admin simulate controls are for admin accounts only.',
      },
      {
        id: 'is-it-free',
        question: 'Is it free?',
        answer:
          'Yes. Krikbuzz Live is a demo and educational project with no real money, no betting, and no ads. Leaderboard points are for fun only.',
      },
    ],
  },
  {
    id: 'live-match',
    title: 'Live match',
    items: [
      {
        id: 'how-fast-updates',
        question: 'How fast do updates arrive?',
        answer:
          'The ball simulator generates one ball every 3 seconds and pushes it to all connected browsers over WebSocket fan-out.',
      },
      {
        id: 'what-if-internet-drops',
        question: 'What if my internet drops?',
        answer:
          'The app reconnects automatically. On reconnect, your browser sends the last sequence number it received and the server replays every missed ball in order from PostgreSQL so you do not lose updates.',
      },
      {
        id: 'why-match-never-ends',
        question: 'Why does the match never end?',
        answer:
          'The always-live demo match (id "demo") generates one simulated ball every 3 seconds and loops forever.',
      },
    ],
  },
  {
    id: 'predictions-and-leaderboard',
    title: 'Predictions and leaderboard',
    items: [
      {
        id: 'how-predictions-work',
        question: 'How do predictions work?',
        answer:
          'Logged-in fans can predict the runs bucket for the next over—0-5, 6-10, or 11+—before that over starts. Only one prediction is allowed per fan per over, and results feed into the live leaderboard.',
      },
      {
        id: 'how-scoring-done',
        question: 'How is scoring done?',
        answer:
          'Predictions are scored after the over completes: 10 points for picking the right bucket and 3 points for the next bucket. Points are for fun only.',
      },
      {
        id: 'why-cant-predict-after-over-starts',
        question: "Why can't I predict after the over starts?",
        answer:
          'Predictions lock as soon as the over starts so every fan makes their pick before seeing any ball in that over.',
      },
      {
        id: 'can-i-change-prediction',
        question: 'Can I change a prediction?',
        answer:
          'Each fan gets one prediction per over before it starts. Once the over starts, predictions lock so they can be scored after the over completes.',
      },
    ],
  },
  {
    id: 'chat',
    title: 'Chat',
    items: [
      {
        id: 'are-there-chat-rules',
        question: 'Are there chat rules?',
        answer:
          'Yes. Live chat is real-time per match and moderated to block abusive content. Please avoid harassing, hateful, explicit, or abusive messages, and do not share sensitive personal details.',
      },
      {
        id: 'why-message-blocked',
        question: 'Why was my message blocked?',
        answer:
          'Every chat message is checked by a fast local filter and by Google Gemini moderation. If Gemini is unavailable, the local filter still blocks abusive messages. Blocked messages return HTTP 422.',
      },
      {
        id: 'is-there-message-limit',
        question: 'Is there a message limit?',
        answer:
          'Yes. Chat is rate-limited to 5 messages per 10 seconds to keep the conversation readable and prevent spam.',
      },
    ],
  },
  {
    id: 'ai',
    title: 'AI',
    items: [
      {
        id: 'how-ai-commentary-works',
        question: 'How does AI commentary work?',
        answer:
          'AI commentary is generated from ball data only for key moments (wickets, fours, sixes, wides, no-balls and the last ball of each over). Other balls show a standard template line. AI text can be wrong or delayed and never blocks the live feed.',
      },
      {
        id: 'what-is-ask-the-match',
        question: 'What is Ask the Match?',
        answer:
          'Ask the Match is a login-required Q&A feature powered by Google Gemini. It answers questions only from stored match data, never invents numbers, and refuses questions the data cannot answer.',
      },
      {
        id: 'can-ai-be-wrong',
        question: 'Can the AI be wrong?',
        answer:
          'Yes. AI text can be wrong or delayed, and it never blocks the live feed.',
      },
      {
        id: 'does-ai-see-personal-data',
        question: 'Does AI see my personal data?',
        answer:
          'Chat messages and Ask the Match questions may be sent to Google Gemini for moderation and answers. AI commentary is generated from ball data only for key moments (wickets, fours, sixes, wides, no-balls and the last ball of each over). Other balls show a standard template line. Please avoid putting private personal details in chat or questions.',
      },
    ],
  },
  {
    id: 'account-and-privacy',
    title: 'Account and privacy',
    items: [
      {
        id: 'how-password-stored',
        question: 'How is my password stored?',
        answer:
          'Passwords are stored hashed with bcrypt and never in plain text. Sessions use a JWT bearer token valid for 7 days, stored in your browser’s local storage.',
      },
      {
        id: 'how-delete-data',
        question: 'How do I delete my data?',
        answer:
          'You can request deletion of your account and data by contacting Siddharth Productions through any of the social links below. Logging out also removes the login token from your browser’s local storage.',
      },
      {
        id: 'who-built-this',
        question: 'Who built this?',
        answer:
          'Krikbuzz Live is built by Siddharth Productions using React, Vite, Tailwind, Node.js, Express, ws WebSocket, PostgreSQL, JWT, bcrypt, and Google Gemini.',
      },
    ],
  },
];

/**
 * Accessible FAQ page rendered at `/faq`.
 * - Full-width hero + sticky "On this page" category sidebar on desktop (collapsible on mobile).
 * - Smooth CSS grid accordion animation with keyboard-accessible buttons (`aria-expanded`,
 *   `aria-controls`) and only one question open at a time across the page.
 * - Ends with a "Still have questions?" card linking to the social channels.
 */
export function FaqPage() {
  const [openId, setOpenId] = useState<string | null>(FAQ_CATEGORIES[0].items[0].id);
  const [activeCategoryId, setActiveCategoryId] = useState<string>(FAQ_CATEGORIES[0].id);
  const [mobileTocOpen, setMobileTocOpen] = useState(false);

  // Highlight the category currently in view in the sticky sidebar.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;

    const elements = FAQ_CATEGORIES.map((category) => document.getElementById(category.id)).filter(
      (el): el is HTMLElement => el !== null,
    );

    if (elements.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);

        if (visible[0]?.target.id) {
          setActiveCategoryId(visible[0].target.id);
        }
      },
      { rootMargin: '-96px 0px -60% 0px', threshold: [0, 0.25, 0.5] },
    );

    for (const el of elements) {
      observer.observe(el);
    }

    return () => observer.disconnect();
  }, []);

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
    setActiveCategoryId(id);
    setMobileTocOpen(false);
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.history.replaceState(null, '', `#${id}`);
  };

  const toggleItem = (id: string) => {
    setOpenId((prev) => (prev === id ? null : id));
  };

  const handleBackToTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <main className="w-full min-w-0 px-4 sm:px-6 lg:px-8 py-4 sm:py-6 lg:py-8 space-y-5 sm:space-y-6 lg:space-y-8">
      {/* Full-width hero banner */}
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
          Frequently Asked Questions
        </h1>
        <p className="mt-2.5 sm:mt-3 text-base sm:text-lg leading-relaxed text-ink-secondary max-w-4xl break-words">
          Quick answers about Krikbuzz Live, simulated match updates, predictions, moderated chat,
          Gemini AI, and your account privacy.
        </p>
        <p className="mt-3 sm:mt-4 text-xs font-mono text-ink-muted">Last updated: December 2026</p>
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
          <nav aria-label="On this page" className="px-4 pb-4 pt-1 border-t border-line">
            <ol className="space-y-1 text-sm">
              {FAQ_CATEGORIES.map((category, index) => {
                const isActive = activeCategoryId === category.id;
                return (
                  <li key={category.id}>
                    <a
                      href={`#${category.id}`}
                      onClick={handleTocClick(category.id)}
                      className={`min-h-[44px] flex items-center gap-2.5 px-3 py-2 rounded-lg transition-colors duration-150 ${
                        isActive
                          ? 'bg-surface-raised text-ink font-medium'
                          : 'text-ink-muted hover:text-ink hover:bg-surface-subtle'
                      }`}
                    >
                      <span className="font-mono text-xs text-accent-text tabular-nums shrink-0">
                        {index + 1}.
                      </span>
                      <span className="truncate">{category.title}</span>
                    </a>
                  </li>
                );
              })}
            </ol>
          </nav>
        ) : null}
      </div>

      {/* Desktop two-column split: ~25% sticky sidebar + ~75% FAQ accordions */}
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_3fr] gap-6 lg:gap-8 lg:items-start">
        <aside className="hidden lg:block lg:sticky lg:top-24 lg:self-start lg:h-fit min-w-0">
          <div className="h-fit bg-surface border border-line rounded-2xl p-5">
            <h2 className="text-xs font-bold uppercase tracking-wider text-ink-muted px-2.5">
              On this page
            </h2>
            <nav aria-label="On this page" className="mt-3">
              <ol className="space-y-1 text-sm">
                {FAQ_CATEGORIES.map((category, index) => {
                  const isActive = activeCategoryId === category.id;
                  return (
                    <li key={category.id}>
                      <a
                        href={`#${category.id}`}
                        onClick={handleTocClick(category.id)}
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
                        <span className="leading-snug">{category.title}</span>
                      </a>
                    </li>
                  );
                })}
              </ol>
            </nav>
          </div>
        </aside>

        <div className="min-w-0 w-full space-y-5 sm:space-y-6">
          <div className="w-full bg-surface border border-line rounded-2xl p-4 sm:p-8 lg:p-10">
            <div className="divide-y divide-line">
              {FAQ_CATEGORIES.map((category, index) => (
                <RevealSection
                  key={category.id}
                  className={index === 0 ? 'pb-6 sm:pb-8' : 'py-6 sm:py-8'}
                >
                  <section id={category.id} className="scroll-mt-20 lg:scroll-mt-24 space-y-4">
                    <h2 className="text-lg sm:text-xl lg:text-2xl font-semibold tracking-tight text-ink break-words">
                      <span className="text-accent-text font-mono text-base sm:text-lg lg:text-xl mr-2 tabular-nums">
                        {index + 1}.
                      </span>
                      {category.title}
                    </h2>

                    <div className="max-w-4xl border border-line rounded-xl divide-y divide-line bg-surface-subtle/50 overflow-hidden">
                      {category.items.map((item) => {
                        const isOpen = openId === item.id;
                        const panelId = `faq-panel-${item.id}`;
                        const buttonId = `faq-button-${item.id}`;
                        return (
                          <div key={item.id}>
                            <h3 className="m-0">
                              <button
                                id={buttonId}
                                type="button"
                                onClick={() => toggleItem(item.id)}
                                aria-expanded={isOpen}
                                aria-controls={panelId}
                                className="w-full min-h-[52px] px-4 sm:px-5 py-3.5 text-left flex items-center justify-between gap-4 text-sm sm:text-base font-medium text-ink hover:bg-surface-raised/60 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent cursor-pointer"
                              >
                                <span className="min-w-0 break-words">{item.question}</span>
                                <ChevronDown
                                  className={`w-4 h-4 text-ink-muted shrink-0 transition-transform duration-200 ${
                                    isOpen ? 'rotate-180 text-accent-text' : ''
                                  }`}
                                  aria-hidden="true"
                                />
                              </button>
                            </h3>

                            <div
                              id={panelId}
                              role="region"
                              aria-labelledby={buttonId}
                              className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                                isOpen
                                  ? 'grid-rows-[1fr] opacity-100'
                                  : 'grid-rows-[0fr] opacity-0'
                              }`}
                            >
                              <div className="overflow-hidden">
                                <p className="px-4 sm:px-5 pb-4 pt-0.5 text-sm sm:text-[15px] leading-relaxed text-ink-secondary break-words">
                                  {item.answer}
                                </p>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                </RevealSection>
              ))}
            </div>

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
          </div>

          {/* Bottom "Still have questions?" card */}
          <RevealSection>
            <section
              aria-labelledby="still-have-questions"
              className="w-full bg-surface border border-line rounded-2xl p-5 sm:p-8"
            >
              <h2
                id="still-have-questions"
                className="text-lg sm:text-xl font-semibold tracking-tight text-ink"
              >
                Still have questions?
              </h2>
              <p className="mt-2 text-sm sm:text-base text-ink-secondary max-w-2xl leading-relaxed">
                Reach out to Siddharth Productions through any of the official social links below.
              </p>
              <SocialContactLinks />
            </section>
          </RevealSection>
        </div>
      </div>
    </main>
  );
}
