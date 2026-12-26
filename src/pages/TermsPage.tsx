import {
  InfoPageLayout,
  SocialContactLinks,
  type InfoSection,
} from '../components/InfoPageLayout.tsx';

const TERMS_SECTIONS: InfoSection[] = [
  {
    id: 'acceptance',
    title: 'Acceptance',
    content: (
      <p>
        By accessing or using Krikbuzz Live, you agree to these Terms &amp; Conditions. If you do
        not agree with them, please do not use the service.
      </p>
    ),
  },
  {
    id: 'service-description',
    title: 'Service description',
    content: (
      <p>
        Krikbuzz Live is a demo and educational real-time cricket match centre by Siddharth
        Productions. Anyone can view the live scoreboard, ball-by-ball feed, and leaderboard without
        logging in. Logging in unlocks predictions, live chat, and Ask the Match. Admin-only
        simulate controls are restricted to admin accounts enforced on the server.
      </p>
    ),
  },
  {
    id: 'simulated-data',
    title: 'Simulated data',
    content: (
      <p>
        All matches are simulated by an automated ball simulator (always-live demo match with id{' '}
        <code className="font-mono text-ink">demo</code>, producing one ball every 3 seconds in a
        continuous loop). There is no real match data, no real money, and no betting. Do not rely on
        simulated scores or statistics as real-world match records.
      </p>
    ),
  },
  {
    id: 'accounts-and-security',
    title: 'Accounts and security',
    content: (
      <p>
        You may sign up with your name, email, and password. Passwords are stored hashed with
        bcrypt (never in plain text), and authenticated sessions use a JWT bearer token valid for 7
        days. Roles (<code className="font-mono text-ink">fan</code> and{' '}
        <code className="font-mono text-ink">admin</code>) are enforced on the server. You are
        responsible for keeping your password private and for activity performed using your account
        or token.
      </p>
    ),
  },
  {
    id: 'predictions-for-fun-only',
    title: 'Predictions for fun only',
    content: (
      <p>
        Before each over starts, logged-in fans may submit one prediction for the next over&rsquo;s
        runs bucket (0–5, 6–10, or 11+). Predictions lock once the over begins and are scored after
        the over: 10 points for the right bucket and 3 points for the next bucket. Points and
        leaderboard rankings are for fun only—no real money, betting, or cash prizes are involved.
      </p>
    ),
  },
  {
    id: 'chat-conduct',
    title: 'Chat conduct and prohibited content',
    content: (
      <>
        <p>When using live chat or Ask the Match, you agree not to:</p>
        <ul className="list-disc pl-5 space-y-1.5">
          <li>Send abusive, harassing, hateful, explicit, or unlawful messages.</li>
          <li>Spam or bypass the chat rate limit.</li>
          <li>Attempt to abuse, disrupt, or gain unauthorized access to admin controls or APIs.</li>
          <li>Share sensitive personal details (such as passwords) in chat or questions.</li>
        </ul>
      </>
    ),
  },
  {
    id: 'ai-moderation-disclaimer',
    title: 'AI moderation and AI content disclaimer',
    content: (
      <p>
        Every chat message is checked by a fast local filter and by Google Gemini moderation. If
        Gemini is unavailable, the local filter still blocks abusive messages. Blocked messages
        return HTTP 422. AI commentary is generated from ball data only for key moments (wickets,
        fours, sixes, wides, no-balls and the last ball of each over). Other balls show a standard
        template line. AI text can be wrong or delayed and never blocks the live feed. Gemini also
        powers Ask the Match answers (grounded only in stored match data, refusing questions the
        data cannot answer and never inventing numbers).
      </p>
    ),
  },
  {
    id: 'rate-limits-fair-use',
    title: 'Rate limits and fair use',
    content: (
      <p>
        To keep the service fair and stable, rate limits apply—including a limit of 5 chat messages
        per 10 seconds per match and rate limits on authentication routes. Please do not attempt to
        circumvent these limits or overload the server or WebSocket connection.
      </p>
    ),
  },
  {
    id: 'admin-rights',
    title: 'Admin rights to remove content or accounts',
    content: (
      <p>
        Siddharth Productions reserves the right to remove chat messages, adjust or clear demo
        data, or restrict or remove accounts that violate these terms or misuse the service.
      </p>
    ),
  },
  {
    id: 'intellectual-property',
    title: 'Intellectual property',
    content: (
      <p>
        The Krikbuzz Live name, design, and original source code belong to Siddharth Productions.
        Third-party libraries and services remain the property of their respective owners.
      </p>
    ),
  },
  {
    id: 'availability',
    title: 'Availability (“as is”)',
    content: (
      <p>
        Krikbuzz Live is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo; for demo and
        educational use, with no guarantees regarding uninterrupted availability, response times, or
        permanent storage of demo data.
      </p>
    ),
  },
  {
    id: 'limitation-of-liability',
    title: 'Limitation of liability',
    content: (
      <p>
        To the fullest extent permitted by law, Siddharth Productions is not liable for any direct
        or indirect damages arising from your use of, or inability to use, Krikbuzz Live, including
        simulated match data, blocked chat messages, or AI-generated content.
      </p>
    ),
  },
  {
    id: 'changes',
    title: 'Changes',
    content: (
      <p>
        These Terms &amp; Conditions may be updated as the project evolves. The &ldquo;Last
        updated&rdquo; date at the top reflects the latest revision. Continuing to use Krikbuzz Live
        after changes are posted means you accept the updated terms.
      </p>
    ),
  },
  {
    id: 'contact',
    title: 'Contact',
    content: (
      <>
        <p>
          You can reach Siddharth Productions about these terms through any of the social links
          below:
        </p>
        <SocialContactLinks />
      </>
    ),
  },
];

export function TermsPage() {
  return (
    <InfoPageLayout
      title="Terms & Conditions"
      intro="Terms governing your use of Krikbuzz Live, simulated match data, accounts, fun-only predictions, moderated chat, and Gemini AI features."
      lastUpdated="Last updated: December 2026"
      sections={TERMS_SECTIONS}
    />
  );
}
