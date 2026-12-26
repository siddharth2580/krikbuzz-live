import { SOCIAL_LINKS } from '../components/Footer.tsx';
import {
  InfoPageLayout,
  SocialContactLinks,
  type InfoSection,
} from '../components/InfoPageLayout.tsx';

const ABOUT_SECTIONS: InfoSection[] = [
  {
    id: 'what-is-krikbuzz-live',
    title: 'What is Krikbuzz Live',
    content: (
      <>
        <p>
          Krikbuzz Live is a demo and educational real-time cricket match centre built by{' '}
          <strong className="text-ink font-medium">Siddharth Productions</strong>. It streams an
          always-live simulated match with id <code className="font-mono text-ink">demo</code>,
          generating one ball every 3 seconds in a continuous loop.
        </p>
        <p>
          There is no real match data, no real money, and no betting involved. Everything is built
          to demonstrate real-time web updates, authentication, persistence, and AI-assisted match
          features in one place.
        </p>
      </>
    ),
  },
  {
    id: 'key-features',
    title: 'Key features',
    content: (
      <ul className="list-disc pl-5 space-y-2">
        <li>
          <strong className="text-ink font-medium">Public match centre (no login):</strong> Live
          scoreboard, ball-by-ball commentary feed, and leaderboard are open to everyone.
        </li>
        <li>
          <strong className="text-ink font-medium">Over predictions (login required):</strong>{' '}
          Before each over, predict the runs bucket for the next over (0–5, 6–10, or 11+). Picks
          lock when the over starts, one prediction per fan per over, and score 10 points for the
          exact bucket or 3 points for the next bucket. Points are for fun only.
        </li>
        <li>
          <strong className="text-ink font-medium">Live chat (login required):</strong> Real-time
          chat per match, limited to 5 messages per 10 seconds. Every chat message is checked by a
          fast local filter and by Google Gemini moderation. If Gemini is unavailable, the local
          filter still blocks abusive messages. Blocked messages return HTTP 422.
        </li>
        <li>
          <strong className="text-ink font-medium">Ask the Match &amp; AI commentary:</strong>{' '}
          AI commentary is generated from ball data only for key moments (wickets, fours, sixes,
          wides, no-balls and the last ball of each over). Other balls show a standard template
          line. AI text can be wrong or delayed and never blocks the live feed. Ask the Match answers
          questions strictly from stored match data.
        </li>
        <li>
          <strong className="text-ink font-medium">Admin simulate controls:</strong> Admin-only
          actions to control the live match simulator.
        </li>
      </ul>
    ),
  },
  {
    id: 'how-it-works',
    title: 'How it works',
    content: (
      <>
        <p>Krikbuzz Live connects four core layers on the server:</p>
        <ul className="list-disc pl-5 space-y-2">
          <li>
            <strong className="text-ink font-medium">Simulator:</strong> Runs an always-live demo
            match (<code className="font-mono text-ink">demo</code>), generating one simulated ball
            every 3 seconds and looping continuously so there is always live action to follow.
          </li>
          <li>
            <strong className="text-ink font-medium">WebSocket and replay:</strong> Broadcasts each
            new ball to connected fans via WebSocket fan-out. When a client reconnects, it sends its
            last sequence number and receives every missed ball in order.
          </li>
          <li>
            <strong className="text-ink font-medium">Database:</strong> PostgreSQL stores ball data,
            user accounts (name, email, bcrypt-hashed password, role), predictions, and chat
            messages.
          </li>
          <li>
            <strong className="text-ink font-medium">AI (Google Gemini):</strong> AI commentary is
            generated from ball data only for key moments (wickets, fours, sixes, wides, no-balls
            and the last ball of each over). Other balls show a standard template line. AI text can
            be wrong or delayed and never blocks the live feed. Every chat message is checked by a
            fast local filter and by Google Gemini moderation. If Gemini is unavailable, the local
            filter still blocks abusive messages. Blocked messages return HTTP 422. &ldquo;Ask the
            Match&rdquo; answers questions strictly from stored match data (refusing questions the
            data cannot answer and never inventing numbers).
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'roles',
    title: 'Roles',
    content: (
      <>
        <p>Access is enforced on the server using signed 7-day JWT bearer tokens:</p>
        <ul className="list-disc pl-5 space-y-2">
          <li>
            <strong className="text-ink font-medium">Public (no login):</strong> View the live
            scoreboard, ball-by-ball feed, and leaderboard.
          </li>
          <li>
            <strong className="text-ink font-medium">Fan:</strong> Default role assigned on sign up
            (name, email, password). Adds access to predictions, live chat, and Ask the Match.
          </li>
          <li>
            <strong className="text-ink font-medium">Admin:</strong> Includes admin-only access to
            the match simulate controls enforced server-side.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'tech-stack',
    title: 'Tech stack',
    content: (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
        {[
          { area: 'Frontend', items: 'React, Vite, Tailwind' },
          { area: 'Backend & Realtime', items: 'Node.js, Express, ws WebSocket' },
          { area: 'Database & Auth', items: 'PostgreSQL, JWT (7-day bearer token), bcrypt' },
          { area: 'AI', items: 'Google Gemini' },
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
    id: 'demo-disclaimer',
    title: 'Demo disclaimer',
    content: (
      <p>
        Krikbuzz Live is strictly a demo and educational project. All matches are simulated by a
        ball simulator—there is no real match data, no real money, and no betting. Points and
        leaderboard rankings are for fun only.
      </p>
    ),
  },
  {
    id: 'about-the-builder',
    title: 'About the builder',
    content: (
      <>
        <p>
          Krikbuzz Live is built by{' '}
          <strong className="text-ink font-medium">Siddharth Productions</strong>. You can explore
          more work on the{' '}
          <a
            href={SOCIAL_LINKS.website}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent-text hover:text-ink underline underline-offset-2 transition-colors duration-150"
          >
            website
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
          , or connect via any of the official social links below.
        </p>
        <SocialContactLinks />
      </>
    ),
  },
];

export function AboutPage() {
  return (
    <InfoPageLayout
      title="About Krikbuzz Live"
      intro="A demo and educational real-time cricket match centre by Siddharth Productions featuring a simulated live match, WebSocket replay, predictions, moderated chat, and Gemini AI."
      lastUpdated="Last updated: December 2026"
      sections={ABOUT_SECTIONS}
    />
  );
}
