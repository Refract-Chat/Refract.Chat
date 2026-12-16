import { usePageTitle } from "../hooks/usePageTitle";

const collected = [
  "Account: username, email, password (stored as a hash), display name, pictures, bio and status.",
  "Posts: messages, reactions, polls, files, servers, channels and direct messages.",
  "Connections: IP address, sign-in sessions and device names. Only instance admins can see these.",
  "Notifications: a push token for each phone with notifications on.",
  "Calls: who is in a voice channel. Audio and video are streamed live and not recorded.",
  "Error reports: the error, the page you were on, and your account ID if signed in. Kept for 48 hours.",
  "Statistics: totals such as message counts and server load. No IP addresses, user IDs or message content.",
  "Your browser: sign-in details and preferences, such as volume and layout. These stay on your device.",
];

const visibility = [
  {
    who: "Instance admins",
    what: "A few people. They can see IP address history, manage bans and delete accounts. Their access also skips channel permission checks, so they can read any message on the instance, including private channels and direct messages.",
  },
  {
    who: "Instance moderators",
    what: "Can see lists of users and servers, and the approval queue. They cannot see IP addresses or email addresses.",
  },
  {
    who: "Server admins and moderators",
    what: "Only see their own server: its bans, audit log and the channels they can access. They cannot see IP addresses or email addresses.",
  },
  {
    who: "Server members",
    what: "See other members' name, picture and status, and messages in channels they can view.",
  },
  {
    who: "People you message",
    what: "Can see those messages.",
  },
  {
    who: "Other instances",
    what: "See what is needed when you talk to people on them, or join their servers.",
  },
  {
    who: "Only you",
    what: "Can see your own email address.",
  },
];

const services = [
  {
    name: "Email provider",
    detail: "Sends sign-up verification and password emails.",
  },
  {
    name: "Push relay",
    detail:
      "Passes notifications on to Apple and Google, by default at relay.refract.chat. Notifications are encrypted with a pre-shared key that your phone sends to this instance when it registers. The relay, Apple and Google do not have the key, so they cannot read the text. They can see which device gets a notification, and when. This instance writes the text before encrypting it, so it can read it.",
  },
  {
    name: "KLIPY",
    detail:
      "Receives the words you search for when you look for GIFs. Your IP address is not sent, because the request comes from the instance. GIF images are then loaded from KLIPY directly, so KLIPY can see the IP address of anyone who views one.",
  },
  {
    name: "gifgooder",
    detail:
      "A GIF library run by Refract, if this instance is set up with one. It receives the words you search for when you look for GIFs. Your IP address is not sent, because the request comes from the instance. GIF images are then loaded from the gifgooder they came from directly, which may belong to another instance this one federates with, so it can see the IP address of anyone who views one.",
  },
  {
    name: "Voice and video STUN server",
    detail:
      "When you join a call, your app asks a STUN server for its public address. That is Google's public server unless this instance runs its own, so Google can see your IP address.",
  },
  {
    name: "Single sign-on provider",
    detail:
      "If this instance lets you sign in with an outside account, that provider handles your sign-in under its own privacy policy.",
  },
];

const retention = [
  { label: "Account and profile", value: "Until deleted." },
  { label: "Messages and files", value: "Until deleted. Nothing is deleted automatically." },
  { label: "IP address history", value: "Until the account is deleted." },
  { label: "Web sign-ins", value: "30 days. Mobile apps stay signed in until you sign out." },
  { label: "Uploads you never send", value: "About 30 minutes." },
  { label: "Error reports", value: "48 hours." },
  { label: "Statistics", value: "30 days by default." },
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold text-foreground">{title}</h2>
      {children}
    </section>
  );
}

export default function PrivacyPolicyPage() {
  usePageTitle("Privacy Policy");

  return (
    // the root elements clip overflow, so this page has to be its own scroll container
    <div className="h-full overflow-y-auto bg-background text-foreground">
      <main className="mx-auto max-w-2xl space-y-10 px-4 py-10 leading-relaxed">
        <header className="space-y-2">
          <h1 className="text-3xl font-bold">Privacy policy</h1>
          <p className="text-sm text-muted-foreground">Last updated: October 17, 2026</p>
        </header>

        <div className="space-y-2 rounded-lg border border-border bg-card p-4">
          <p className="font-semibold">The short version</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>We store what you post, your account details and your IP address.</li>
            <li>
              A few instance admins can see IP addresses and read any message. Server admins only see their own server.
            </li>
            <li>We don't sell your data, show ads or use trackers.</li>
            <li>Deleting your account removes most of your data. Messages you posted stay, without your name.</li>
          </ul>
        </div>

        <Section title="What we collect">
          <ul className="list-disc space-y-2 pl-5">
            {collected.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </Section>

        <Section title="Who can see it">
          <dl className="space-y-3">
            {visibility.map((row) => (
              <div key={row.who}>
                <dt className="font-semibold">{row.who}</dt>
                <dd className="text-sm">{row.what}</dd>
              </div>
            ))}
          </dl>
        </Section>

        <Section title="Services we share data with">
          <ul className="space-y-3">
            {services.map((service) => (
              <li key={service.name}>
                <p className="font-semibold">{service.name}</p>
                <p className="text-sm">{service.detail}</p>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="How long we keep it">
          <dl className="space-y-3">
            {retention.map((row) => (
              <div key={row.label}>
                <dt className="font-semibold">{row.label}</dt>
                <dd className="text-sm">{row.value}</dd>
              </div>
            ))}
          </dl>
        </Section>

        <Section title="Deleting your data">
          <p>
            Deleting an account removes the profile, sign-in details, sessions, push devices, IP address history,
            friends and reactions. Messages, files and other shared content stay, with no author attached.
          </p>
          <p>
            You can delete your account yourself, under Settings, Account. Instance admins can also delete accounts. To
            see what is held about you, ask an instance admin.
          </p>
        </Section>
      </main>
    </div>
  );
}
