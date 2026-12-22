import {
  InfoPageLayout,
  SocialContactLinks,
  type InfoSection,
} from '../components/InfoPageLayout.tsx';

const PRIVACY_SECTIONS: InfoSection[] = [
  {
    id: 'data-collected',
    title: 'Data We Collect',
    content: (
      <>
        <p>
          Krikbuzz Live aims to collect only the minimum information required to power real-time
          and interactive match-centre features:
        </p>
        <ul className="list-disc pl-5 space-y-1.5">
          <li>
            <strong className="text-ink font-medium">Chosen display name:</strong> An optional
            nickname you pick to appear in predictions, the leaderboard, or live chat.
          </li>
          <li>
            <strong className="text-ink font-medium">Predictions and scores:</strong> Match or over
            picks you submit and the resulting fun leaderboard points.
          </li>
          <li>
            <strong className="text-ink font-medium">Chat messages and questions:</strong> Messages
            sent in live chat and prompts submitted to &ldquo;Ask the Match&rdquo;.
          </li>
          <li>
            <strong className="text-ink font-medium">Basic technical logs:</strong> Standard
            server/network metadata (such as connection timestamps, request routes, and browser
            online/offline events) needed to operate the WebSocket server and keep it reliable.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'how-used',
    title: 'How Data Is Used',
    content: (
      <p>
        Collected data is used strictly to deliver core application functionality: displaying
        live match updates, calculating friendly prediction scores and leaderboard rankings,
        delivering and moderating live chat messages, generating AI commentary and answers, and
        diagnosing technical errors or abuse.
      </p>
    ),
  },
  {
    id: 'ai-processing',
    title: 'AI Processing by Google Gemini',
    content: (
      <p>
        When you send a chat message or ask a question through &ldquo;Ask the Match&rdquo;, the
        relevant text and current match context may be transmitted to the Google Gemini API from
        our backend server to perform automated moderation or generate a helpful reply. Please
        avoid sharing sensitive personal information (such as passwords, government IDs, or private
        contact details) in chat or AI prompts.
      </p>
    ),
  },
  {
    id: 'cookies-storage',
    title: 'Cookies and Local Storage',
    content: (
      <p>
        Krikbuzz Live may use browser local storage to remember simple preferences such as your
        chosen display name or interface settings so you do not have to re-enter them on every
        visit. The application does not use invasive third-party advertising trackers or cross-site
        behavioral profiling cookies.
      </p>
    ),
  },
  {
    id: 'retention',
    title: 'Data Retention',
    content: (
      <p>
        Simulated match events kept in live memory are bounded by a rolling buffer and
        automatically discarded as new deliveries arrive. Community content such as chat history,
        predictions, and leaderboard entries may be periodically cleared or reset as part of demo
        cycles or maintenance. Technical logs are retained only as long as reasonably necessary for
        operations and troubleshooting.
      </p>
    ),
  },
  {
    id: 'no-selling',
    title: 'No Selling of Personal Data',
    content: (
      <p>
        We do not sell, rent, or trade your personal information or activity data to advertisers,
        data brokers, or unrelated third parties. Data is shared only with infrastructure and AI
        service providers required to run Krikbuzz Live (such as hosting and the Gemini API).
      </p>
    ),
  },
  {
    id: 'security',
    title: 'Security',
    content: (
      <p>
        Reasonable technical safeguards are used to protect the application, including keeping API
        keys and secrets in server-side environment variables, validating incoming REST and
        WebSocket messages, and using safe client-side rendering practices. However, no online
        service can guarantee absolute security, so please use Krikbuzz Live with care and avoid
        submitting confidential information.
      </p>
    ),
  },
  {
    id: 'children',
    title: 'Children’s Privacy',
    content: (
      <p>
        Krikbuzz Live is intended for a general audience and is not directed to children under the
        age of 13. We do not knowingly collect personal information from children under 13. If you
        believe a child has submitted personal data through the app, please reach out via the
        social links below so it can be promptly removed.
      </p>
    ),
  },
  {
    id: 'user-rights',
    title: 'User Rights and Requests',
    content: (
      <p>
        You may stop using the service at any time and clear local browser storage on your device
        whenever you wish. If you would like to ask about data associated with your display name
        or request removal of chat or prediction entries, please contact Siddharth Productions
        through any of the social channels listed below.
      </p>
    ),
  },
  {
    id: 'changes',
    title: 'Changes to This Policy',
    content: (
      <p>
        This Privacy Policy may be revised as features are added or data practices evolve. Any
        updates will be reflected on this page alongside the updated &ldquo;Last updated&rdquo;
        date above.
      </p>
    ),
  },
  {
    id: 'contact',
    title: 'Contact',
    content: (
      <>
        <p>
          For privacy questions, feedback, or deletion requests, please reach out through any of
          these official social links:
        </p>
        <SocialContactLinks />
      </>
    ),
  },
];

export function PrivacyPage() {
  return (
    <InfoPageLayout
      title="Privacy Policy"
      intro="How Krikbuzz Live handles display names, predictions, chat messages, AI processing via Gemini, browser storage, and your privacy choices."
      sections={PRIVACY_SECTIONS}
    />
  );
}
