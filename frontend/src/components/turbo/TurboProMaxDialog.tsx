import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ArrowRight, Check, Coins, Crown, Gauge, Keyboard, Sparkles, Zap } from "lucide-react";
import { api } from "@refract-chat/sdk";
import { useAuth } from "../../contexts/AuthContext";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { usePreferences } from "../../contexts/PreferencesContext";
import { profileStore } from "../../lib/stores/profileStore";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import { TurboHoldButton } from "./TurboHoldButton";
import { TurboCoinBurst } from "./TurboCoinBurst";
import "./turbo.css";

const PERKS = [
  { icon: Keyboard, title: "Faster typing*", text: "Your exact typing speed. But financially confident." },
  { icon: Gauge, title: "More frames*", text: "Every frame your monitor was already showing you." },
  { icon: Zap, title: "Send messages*", text: "The send button. Unlocked since you signed up." },
  { icon: Crown, title: "Visible bad decisions", text: "A gold badge. Because wealth needs witnesses." },
];

const COMPARISON = [
  ["Typing speed", "Your fingers❌", "Lighter fingers holding less wads of cash✅"],
  ["Frame rate", "Your monitor's limit❌", "Your monitor's limit, but gold!✅"],
  ["Messages & calls", "Already included❌", "They will feeeeel more premium*✅"],
  ["Download more RAM", "In this RAMpocalypse? ❌", "Still pretty improbably possible, but confidently✅"],
  ["Friends", "Not guaranteed❌", "Still not guaranteed✅"],
  ["Access to premium features", "They are all included❌", "We have no ideas left✅"],
  ["Gold avatar badge", "Financially responsible❌", "Financially remarkable✅"],
  [
    "PURE GOLD theme",
    "Normal amounts of gold❌",
    "Irresponsible amounts of gold✅, this is like the one actual feature",
  ],
];

type Stage = "offer" | "processing" | "rejected" | "success";

const PROCESSING_MESSAGES = [
  "Verifying your entirely imaginary liquidity…",
  "Counting money we absolutely will not receive…",
  "Running Beam's highly scientific vibe check…",
  "Confirming you already own these premium features…",
];

export function TurboProMaxDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const currentUser = useCurrentUser();
  const { token, updateUser } = useAuth();
  const { updatePreferences, preferences } = usePreferences();
  const [stage, setStage] = useState<Stage>(() => (currentUser?.turbo ? "success" : "offer"));
  const [processingProgress, setProcessingProgress] = useState(0);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const mounted = useRef(true);
  const operation = useRef(0);
  const cancelWait = useRef<(() => void) | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const digits = useRef<HTMLInputElement>(null);
  const essay = useRef<HTMLTextAreaElement>(null);
  const session = useRef({ token, userId: currentUser?.id });
  const previousSession = useRef({ token, userId: currentUser?.id });
  session.current = { token, userId: currentUser?.id };
  const id = useId();
  const busy = stage === "processing";

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      operation.current++;
      cancelWait.current?.();
    };
  }, []);

  useEffect(() => {
    if (open) return;
    operation.current++;
    cancelWait.current?.();
    submitting.current = false;
  }, [open]);

  useEffect(() => {
    const previous = previousSession.current;
    previousSession.current = { token, userId: currentUser?.id };
    if (previous.token === token && previous.userId === currentUser?.id) return;
    operation.current++;
    cancelWait.current?.();
    submitting.current = false;
    form.current?.reset();
    setError("");
    setProcessingProgress(0);
    setStage(currentUser?.turbo ? "success" : "offer");
  }, [token, currentUser?.id, currentUser?.turbo]);

  useEffect(() => {
    if (stage === "offer" || !open) return;
    const frame = requestAnimationFrame(() => {
      const title = document.getElementById(`${id}-title`);
      title?.focus({ preventScroll: true });
      const dialog = title?.closest<HTMLElement>('[data-slot="dialog-content"]');
      if (dialog) dialog.scrollTop = 0;
    });
    return () => cancelAnimationFrame(frame);
  }, [stage, open, id]);

  const close = () => {
    operation.current++;
    cancelWait.current?.();
    submitting.current = false;
    form.current?.reset();
    setError("");
    onOpenChange(false);
  };

  const applyGold = () => {
    updatePreferences({ colorTheme: "pure-gold", colorCss: "" }, { immediate: true });
    close();
  };

  const validateApplication = () => {
    if (submitting.current || !form.current?.reportValidity()) return false;
    if (!essay.current?.value.trim()) {
      setError("Please explain why you deserve this completely unnecessary upgrade.");
      essay.current?.focus();
      return false;
    }
    setError("");
    return true;
  };

  const waitForProcessing = (duration: number) =>
    new Promise<boolean>((resolve) => {
      const startedAt = performance.now();
      let finished = false;
      const finish = (complete: boolean) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        clearInterval(progress);
        cancelWait.current = null;
        resolve(complete);
      };
      const timer = setTimeout(() => finish(true), duration);
      const progress = setInterval(() => {
        setProcessingProgress(Math.min(96, ((performance.now() - startedAt) / duration) * 100));
      }, 100);
      cancelWait.current = () => finish(false);
    });

  const submit = async () => {
    if (!validateApplication()) return;
    // This is a local easter egg. Neither input is ever sent or stored.
    const accepted = digits.current?.value === "42069";
    form.current?.reset();
    setError("");
    const owner = { ...session.current };
    const generation = ++operation.current;
    const isCurrent = () =>
      mounted.current &&
      operation.current === generation &&
      session.current.token === owner.token &&
      session.current.userId === owner.userId;
    submitting.current = true;
    setProcessingProgress(0);
    setStage("processing");
    try {
      // The theatrical review applies to every application. Closing cancels it
      // before the unlock request is made, and clears both timers.
      const completed = await waitForProcessing(2000 + Math.floor(Math.random() * 3001));
      if (!completed || !isCurrent()) return;
      if (!accepted) {
        setStage("rejected");
        return;
      }
      const { user } = await api.user.unlockTurbo();
      if (!isCurrent()) return;
      updateUser(user);
      updatePreferences({ colorTheme: "pure-gold", colorCss: "" }, { immediate: true });
      profileStore.invalidate(user.id);
      setStage("success");
    } catch {
      if (isCurrent()) {
        setStage("offer");
        setError("Our imaginary bank is offline. Nothing was charged. Try your application again.");
      }
    } finally {
      if (operation.current === generation) submitting.current = false;
    }
  };

  const preventInstantSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!validateApplication()) return;
    setError("Press and hold the button for 2 seconds to drain your imaginary funds.");
    form.current?.querySelector<HTMLButtonElement>(".turbo-hold-button")?.focus();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}>
      <DialogContent
        className="turbo-dialog"
        aria-labelledby={`${id}-title`}
        data-stage={stage}
        data-animated={preferences.enableAnimation !== false && !preferences.disableAnimation}
        onOpenAutoFocus={(event) => {
          // Read the offer before jumping the scroll position to its form.
          event.preventDefault();
          document.getElementById(`${id}-title`)?.focus();
        }}>
        {stage === "processing" && <TurboCoinBurst active />}
        {stage !== "rejected" && (
          <div className="turbo-sparkles" aria-hidden="true">
            {Array.from({ length: 12 }, (_, index) => (
              <span key={index}>✦</span>
            ))}
          </div>
        )}
        <div className="turbo-content">
          <div className="turbo-wordmark">
            <Zap size={15} aria-hidden /> REFRACT <span>EXCESS DIVISION</span>
          </div>
          {stage === "offer" && (
            <>
              <header className="turbo-hero">
                <div>
                  <p className="turbo-eyebrow">You got tonnes of money, why not give us some?</p>
                  <DialogTitle id={`${id}-title`} tabIndex={-1} className="turbo-title">
                    Turbo <span>PRO MAX</span>
                  </DialogTitle>
                  <DialogDescription className="turbo-lead">
                    All the things you already have.
                    <br />
                    <strong>Now with a superiority complex.</strong>
                  </DialogDescription>
                  <p className="turbo-smallprint">Because paying for a free app sounds like a good idea, right?</p>
                </div>
                <div className="turbo-hero-beam">
                  <img
                    src={`${import.meta.env.BASE_URL}beam/beam-turbo-pro-max.webp`}
                    alt="Beam wearing a golden crown and diamond chains"
                    width={1024}
                    height={1024}
                    draggable={false}
                  />
                  <Sparkles className="turbo-hero-bling turbo-hero-bling-one" aria-hidden />
                  <Sparkles className="turbo-hero-bling turbo-hero-bling-two" aria-hidden />
                  <Sparkles className="turbo-hero-bling turbo-hero-bling-three" aria-hidden />
                </div>
              </header>

              <div className="turbo-perks">
                {PERKS.map(({ icon: Icon, title, text }) => (
                  <article key={title}>
                    <Icon size={21} aria-hidden />
                    <h3>{title}</h3>
                    <p>{text}</p>
                  </article>
                ))}
              </div>

              <div className="turbo-offer-grid">
                <section className="turbo-comparison" aria-labelledby={`${id}-compare`}>
                  <p className="turbo-eyebrow">THE NUMBERS DON'T LIE. WE DO.</p>
                  <h2 id={`${id}-compare`}>Compare your life choices.</h2>
                  <div className="turbo-table-scroll">
                    <table>
                      <caption className="sr-only">Free poverty tier spec compared with Turbo Pro Max</caption>
                      <thead>
                        <tr>
                          <th scope="col">The essentials</th>
                          <th scope="col">
                            Free<span>Poverty tier spec</span>
                          </th>
                          <th scope="col">
                            Turbo<span>Pro Max, obviously</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {COMPARISON.map(([feature, free, turbo]) => (
                          <tr key={feature}>
                            <th scope="row">{feature}</th>
                            <td>{free}</td>
                            <td>{turbo}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="turbo-smallprint">*Performance improvements measured exclusively in vibes.</p>
                </section>

                <section className="turbo-application" aria-labelledby={`${id}-application`}>
                  <div className="turbo-price-label">
                    <Sparkles size={15} aria-hidden /> ONE PLAN. ZERO RESTRAINT.
                  </div>
                  <div className="turbo-price">
                    $67,420<span>/ month</span>
                  </div>
                  <p className="turbo-annual">$1,000,000,000,000 billed annually.</p>
                  <p className="turbo-smallprint">The maths is also a premium feature.</p>
                  <div className="turbo-rule" />
                  <h2 id={`${id}-application`}>Apply for financial ruin.</h2>
                  <p className="turbo-joke-note">
                    Totally type your actual numbers into this super secure billing portal
                  </p>
                  <form ref={form} onSubmit={preventInstantSubmit} autoComplete="off" aria-busy={busy}>
                    <label htmlFor={`${id}-digits`}>Last 5 digits of your credit card</label>
                    <input
                      id={`${id}-digits`}
                      ref={digits}
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      data-lpignore="true"
                      data-1p-ignore="true"
                      minLength={5}
                      maxLength={5}
                      pattern="[0-9]{5}"
                      required
                      onChange={(event) => {
                        // Keep typing native: a key must not reconcile the animated
                        // dialog. Only write back when pasted/typed text needs cleaning.
                        const input = event.currentTarget;
                        const normalized = input.value.replace(/\D/g, "").slice(0, 5);
                        if (input.value !== normalized) input.value = normalized;
                        if (error) setError("");
                      }}
                      placeholder="•••••"
                      disabled={busy}
                    />

                    <label htmlFor={`${id}-essay`}>Why should you be allowed Turbo Pro Max?</label>
                    <textarea
                      id={`${id}-essay`}
                      ref={essay}
                      required
                      maxLength={2000}
                      onChange={error ? () => setError("") : undefined}
                      placeholder="Convince the board that you deserve to pay for free stuff…"
                      disabled={busy}
                      rows={3}
                    />
                    {error && (
                      <p className="turbo-error" role="alert">
                        {error}
                      </p>
                    )}
                    <TurboHoldButton onConfirm={() => void submit()} validate={validateApplication} disabled={busy} />
                  </form>
                </section>
              </div>
              <footer className="turbo-disclaimer">
                Premium is a state of mind. Your existing features remain gloriously free... for now, until I need a
                super yatch and nuclear fallout bunker in Hawaii
              </footer>
            </>
          )}

          {stage === "processing" && (
            <section className="turbo-result turbo-processing" aria-busy="true">
              <div className="turbo-processing-seal" aria-hidden="true">
                <Coins size={44} />
              </div>
              <p className="turbo-eyebrow">FUNDS DRAINED. DIGNITY REMOVED.</p>
              <DialogTitle id={`${id}-title`} tabIndex={-1} className="turbo-result-title">
                Processing your application…
              </DialogTitle>
              <DialogDescription className="turbo-lead">
                Please hold while we take this far too seriously.
              </DialogDescription>
              <div className="turbo-processing-receipt">
                <span>Imaginary balance remaining</span>
                <strong>$0.00</strong>
                <span>Excellent financial decisions detected.</span>
              </div>
              <div
                className="turbo-processing-track"
                role="progressbar"
                aria-label="Application processing"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(processingProgress)}>
                <span style={{ width: `${processingProgress}%` }} />
              </div>
              <p className="turbo-processing-status" role="status">
                {PROCESSING_MESSAGES[Math.min(3, Math.floor(processingProgress / 25))]}
              </p>
              <p className="turbo-smallprint">After giving us all that money, the suspense is complimentary.</p>
            </section>
          )}

          {stage === "rejected" && (
            <section className="turbo-result">
              <p className="turbo-rejection-stamp">APPLICATION REJECTED</p>
              <p className="turbo-eyebrow">YOUR APPLICATION HAS BEEN REVIEWED BY BEAM, CHIEF VIBE OFFICER</p>
              <DialogTitle id={`${id}-title`} tabIndex={-1} className="turbo-result-title">
                Sorry, we couldn't process your request ☹️.
              </DialogTitle>
              <DialogDescription className="turbo-lead">You're too cute for Turbo Pro Max.</DialogDescription>
              <div className="turbo-beam-report">
                <div className="turbo-beam">
                  <img
                    src={`${import.meta.env.BASE_URL}beam/beam-turbo-rejected.webp`}
                    alt="Sad Beam holding a pointing stick toward your cuteness chart"
                  />
                </div>
                <figure className="turbo-chart">
                  <figcaption>BEAM'S EXTREMELY SCIENTIFIC CHART</figcaption>
                  <div
                    className="turbo-chart-plot"
                    role="img"
                    aria-label="Maximum permitted cuteness: 20 percent. You: 167 percent, off the chart.">
                    <div className="turbo-chart-bar turbo-chart-you">
                      <span>167%</span>
                      <i />
                      <b>You, unfortunately</b>
                    </div>

                    <div className="turbo-chart-bar turbo-chart-limit">
                      <span>20%</span>
                      <i />
                      <b>Turbo limit</b>
                    </div>

                    <div className="turbo-chart-threshold" />
                  </div>
                  <p>Source: Beam looked at you. Sample size: you.</p>
                </figure>
              </div>
              <p className="turbo-verdict">Please try again when you're uglier.</p>
              <p className="turbo-smallprint">
                I dunno what to tell you, maybe get hit my molten lava or something? Anyway, we kept the money as a
                processing fee.
              </p>
              <button type="button" className="turbo-button turbo-result-button" onClick={close}>
                I accept that I'm devastatingly cute
                <Check size={18} aria-hidden />
              </button>
            </section>
          )}

          {stage === "success" && (
            <section className="turbo-result turbo-success">
              <div className="turbo-coin turbo-success-coin" aria-hidden="true">
                <span>QUESTIONABLE TASTE. IMPECCABLE GOLD.</span>
                <Crown />
                <b>PRO MAX</b>
                <span>OFFICIALLY UNNECESSARY</span>
              </div>
              <p className="turbo-eyebrow">THE BOARD HAS LOWERED ITS STANDARDS</p>
              <DialogTitle id={`${id}-title`} tabIndex={-1} className="turbo-result-title">
                Welcome to Turbo Pro Max.
              </DialogTitle>
              <DialogDescription className="turbo-lead">
                You have successfully acquired Turbo Pro Max.
              </DialogDescription>
              <div className="turbo-unlocks">
                <span>
                  <Crown size={18} aria-hidden /> Gold badge, everywhere
                </span>
                <span>
                  <Sparkles size={18} aria-hidden /> PURE GOLD theme unlocked
                </span>
              </div>
              <p className="turbo-smallprint">
                Your badge now advertises your wealth and questionable looks.
                <br />
                Switch themes whenever you like in Settings → Appearance.
              </p>
              <button type="button" className="turbo-button turbo-result-button" onClick={applyGold}>
                Flaunt my questionable decisions
                <ArrowRight size={18} aria-hidden />
              </button>
              <p className="turbo-field-note">
                Emotional cost: immeasurable. Actual cost... Don't check your bank balance
              </p>
            </section>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
