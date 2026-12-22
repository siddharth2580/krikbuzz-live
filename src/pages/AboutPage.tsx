import { SOCIAL_LINKS } from '../components/Footer.tsx';
import {
  InfoPageLayout,
  SocialContactLinks,
  type InfoSection,
} from '../components/InfoPageLayout.tsx';

const ABOUT_SECTIONS: InfoSection[] = [
  {
    id: 'what-is-krikbuzz-live',
    title: 'What Krikbuzz Live Is',
    content: (
      <>
        <p>
          Krikbuzz Live is a real-time cricket match centre designed to bring the pace and energy
          of a live T20 broadcast into a fast, mobile-first web experience. Built by Siddharth
          Productions, it combines instant ball-by-ball updates, community participation, and
          intelligent commentary in one clean interface.
        </p>
        <p>
          Rather than refreshing a static scoreboard, fans stay connected to a persistent live
          stream where every delivery, boundary, wicket, and innings shift appears automatically
          the moment it happens.
        </p>
      </>
    ),
  },
  {
    id: 'key-features',
    title: 'Key Features',
    content: (
      <ul className="list-disc pl-5 space-y-2">
        <li>
          <strong className="text-ink font-medium">Real-time ball-by-ball via WebSocket:</strong>{' '}
          Instant push updates with automatic reconnect, client-side heartbeat detection, and
          color-coded delivery chips.
        </li>
        <li>
          <strong className="text-ink font-medium">Always-live demo match:</strong> A continuous
          simulated T20 fixture that automatically moves between innings and restarts cleanly when
          each match concludes.
        </li>
        <li>
          <strong className="text-ink font-medium">Predictions and leaderboard:</strong> Friendly,
          points-based over and outcome predictions with a live community leaderboard for fun
          competition.
        </li>
        <li>
          <strong className="text-ink font-medium">Live chat with AI moderation:</strong> Real-time
          match-day conversation supported by automated moderation checks to keep discussions
          respectful and readable.
        </li>
        <li>
          <strong className="text-ink font-medium">AI commentary and Q&amp;A (Ask the Match):</strong>{' '}
          Dynamic natural-language commentary lines and interactive match Q&amp;A grounded in the
          current live scorecard and recent deliveries.
        </li>
      </ul>
    ),
  },
  {
    id: 'how-it-works',
    title: 'How It Works',
    content: (
      <>
        <p>
          At the core of Krikbuzz Live is a server-authoritative pipeline designed for reliability
          and low latency:
        </p>
        <ul className="list-disc pl-5 space-y-2">
          <li>
            <strong className="text-ink font-medium">Ball simulator:</strong> Generates realistic
            T20 deliveries every few seconds—tracking strike rotation, over changes, extras,
            wickets, run rate, and second-innings targets.
          </li>
          <li>
            <strong className="text-ink font-medium">WebSocket broadcast layer:</strong> Pushes
            snapshots on connect and every new delivery event instantly to all subscribed clients
            while cleaning up dropped connections with periodic heartbeats.
          </li>
          <li>
            <strong className="text-ink font-medium">Database layer:</strong> Stores persistent
            match history, player prediction picks, leaderboard standings, and chat messages so
            fans can return to past moments across sessions.
          </li>
          <li>
            <strong className="text-ink font-medium">Gemini AI integration:</strong> Powers live
            commentary enrichment, automated chat safety checks, and context-aware answers for the
            Ask the Match assistant.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'tech-stack',
    title: 'Tech Stack',
    content: (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
        {[
          { area: 'Backend & Real-time', items: 'Node.js, Express, WebSocket (ws), TypeScript' },
          { area: 'Frontend & Styling', items: 'React, Vite, Tailwind CSS, Lucide Icons' },
          { area: 'AI & Intelligence', items: 'Google Gemini API for commentary, moderation & Q&A' },
          { area: 'Data & Persistence', items: 'Server-managed match state & cloud database storage' },
        ].map((item) => (
          <div
            key={item.area}
            className="bg-surface border border-line rounded-xl p-4 transition-colors duration-150 hover:border-line-strong"
          >
            <h3 className="text-sm font-semibold text-ink">{item.area}</h3>
            <p className="mt-1 text-xs leading-relaxed text-ink-muted">{item.items}</p>
          </div>
        ))}
      </div>
    ),
  },
  {
    id: 'built-by',
    title: 'Who Built It',
    content: (
      <>
        <p>
          Krikbuzz Live is designed and engineered by{' '}
          <strong className="text-ink font-medium">Siddharth Productions</strong>. You can explore
          more projects and source code on the{' '}
          <a
            href={SOCIAL_LINKS.website}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent-text hover:text-ink underline underline-offset-2 transition-colors duration-150"
          >
            official website
          </a>{' '}
          and{' '}
          <a
            href={SOCIAL_LINKS.github}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent-text hover:text-ink underline underline-offset-2 transition-colors duration-150"
          >
            GitHub
          </a>
          .
        </p>
        <SocialContactLinks />
      </>
    ),
  },
  {
    id: 'demo-note',
    title: 'Demo & Educational Project Notice',
    content: (
      <p>
        Krikbuzz Live is a demo and educational full-stack project. All scores, deliveries, team
        performances, and match results shown in the demo match are computer-simulated and do{' '}
        <strong className="text-ink font-medium">not</strong> represent real-world live cricket
        fixtures or official match statistics. No real money, wagering, or official sports data
        feeds are involved.
      </p>
    ),
  },
];

export function AboutPage() {
  return (
    <InfoPageLayout
      title="About Krikbuzz Live"
      intro="A modern, real-time cricket match centre combining WebSocket streaming, friendly predictions, moderated live chat, and AI-powered commentary."
      sections={ABOUT_SECTIONS}
    />
  );
}
