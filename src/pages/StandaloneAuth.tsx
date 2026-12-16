import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { ArrowLeft, ArrowRight, Loader2, LogOut, Mail, ShieldCheck } from "lucide-react";
import { Brand } from "@/components/Brand";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@/components/ui/input-otp";
import {
  getCurrentAuthUser,
  requestEmailCode,
  signOutFromAuthApi,
  verifyEmailCode,
  type AuthUser,
} from "@/lib/auth-api";

function safeReturnTo(value: string | null) {
  return value?.startsWith("/") && !value.startsWith("//") ? value : "/dashboard";
}

export function StandaloneAuthPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const redirect = safeReturnTo(params.get("returnTo"));
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getCurrentAuthUser()
      .then((user) => {
        if (active && user) navigate(redirect, { replace: true });
      })
      .catch(() => {
        // The form surfaces service configuration and availability errors on submit.
      });
    return () => {
      active = false;
    };
  }, [navigate, redirect]);

  const handleRequestCode = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await requestEmailCode(email.trim());
      setStep("code");
      setNotice("If the address can receive mail, a verification code has been sent.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send the verification code.");
    } finally {
      setBusy(false);
    }
  };

  const handleVerify = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await verifyEmailCode(email.trim(), code);
      navigate(redirect, { replace: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The verification code could not be verified.");
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="relative flex min-h-screen flex-col overflow-hidden bg-background text-foreground">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[520px] bg-[radial-gradient(ellipse_55%_55%_at_50%_0%,rgba(198,166,107,0.13),transparent_70%)]" />
      <header className="relative z-10 mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-4 sm:px-6">
        <Brand />
        <Button variant="ghost" size="sm" onClick={() => navigate("/")} className="h-8 gap-1.5 rounded-lg text-xs text-muted-foreground">
          <ArrowLeft className="size-3.5" /> Back home
        </Button>
      </header>
      <div className="relative z-10 flex flex-1 items-center justify-center px-4 py-10">
        <section className="w-full max-w-md rounded-2xl border border-border/70 bg-card/80 p-7 shadow-2xl shadow-black/30">
          <div className="mb-6 flex size-11 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary">
            {step === "email" ? <ShieldCheck className="size-5" /> : <Mail className="size-5" />}
          </div>
          {step === "email" ? (
            <>
              <h1 className="text-xl font-semibold tracking-tight">Sign in or create your account</h1>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                Enter your email. We will send a one-time code to verify that you own the address.
              </p>
              <form onSubmit={handleRequestCode} className="mt-6 space-y-4">
                <label htmlFor="standalone-auth-email" className="text-xs font-medium text-muted-foreground">Email address</label>
                <Input
                  id="standalone-auth-email"
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={254}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                  disabled={busy}
                />
                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                <Button type="submit" className="h-10 w-full gap-2" disabled={busy || !email.trim()}>
                  {busy ? <Loader2 className="size-4 animate-spin" /> : <Mail className="size-4" />}
                  Send verification code
                </Button>
              </form>
            </>
          ) : (
            <>
              <h1 className="text-xl font-semibold tracking-tight">Verify your email</h1>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                Enter the six-digit code sent to <span className="font-medium text-foreground">{email}</span>.
              </p>
              <form onSubmit={handleVerify} className="mt-6 space-y-5">
                <div className="flex justify-center">
                  <InputOTP value={code} onChange={setCode} maxLength={6} disabled={busy}>
                    <InputOTPGroup>
                      {Array.from({ length: 6 }).map((_, index) => <InputOTPSlot key={index} index={index} />)}
                    </InputOTPGroup>
                  </InputOTP>
                </div>
                {notice && <p className="text-center text-xs text-muted-foreground">{notice}</p>}
                {error && <p role="alert" className="text-center text-sm text-destructive">{error}</p>}
                <Button type="submit" className="h-10 w-full gap-2" disabled={busy || code.length !== 6}>
                  {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                  Verify and continue <ArrowRight className="size-4" />
                </Button>
                <Button type="button" variant="ghost" className="w-full" disabled={busy} onClick={() => { setStep("email"); setCode(""); setError(null); setNotice(null); }}>
                  Use a different email
                </Button>
              </form>
            </>
          )}
          <p className="mt-6 border-t border-border/60 pt-4 text-xs leading-5 text-muted-foreground">
            No guest or demo sign-in is available here. Your account is created only after the email code is verified.
          </p>
        </section>
      </div>
    </main>
  );
}

export function StandaloneAccountPage() {
  const navigate = useNavigate();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getCurrentAuthUser()
      .then((current) => {
        if (!active) return;
        if (!current) navigate("/auth?returnTo=%2Fdashboard", { replace: true });
        else setUser(current);
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : "Could not load your account.");
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => { active = false; };
  }, [navigate]);

  const handleSignOut = async () => {
    setBusy(true);
    try {
      await signOutFromAuthApi();
      navigate("/", { replace: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not end the session.");
      setBusy(false);
    }
  };

  if (busy) {
    return <main className="flex min-h-screen items-center justify-center gap-2 bg-background text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Checking your account…</main>;
  }
  if (error) {
    return <main className="flex min-h-screen items-center justify-center bg-background p-6"><section className="max-w-md rounded-xl border border-border p-6"><h1 className="font-semibold">Account unavailable</h1><p role="alert" className="mt-2 text-sm text-destructive">{error}</p><Button className="mt-4" onClick={() => navigate("/auth")}>Return to sign in</Button></section></main>;
  }
  if (!user) return null;

  return (
    <main className="min-h-screen bg-background px-4 py-12 text-foreground">
      <section className="mx-auto max-w-2xl rounded-2xl border border-border bg-card p-7">
        <div className="flex items-start justify-between gap-4">
          <div><Brand /><h1 className="mt-6 text-xl font-semibold">Your verified account</h1><p className="mt-2 text-sm text-muted-foreground">{user.email}</p></div>
          <Button variant="outline" size="sm" onClick={handleSignOut} disabled={busy}><LogOut className="mr-2 size-4" /> Sign out</Button>
        </div>
        <div className="mt-8 rounded-xl border border-border/70 bg-muted/20 p-5">
          <p className="text-sm font-medium">Email verification successful</p>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            Your account and secure session are active. The independent market API and authentication are being introduced before the remaining dashboard data services. The full workspace will become available after watchlists, scans, and paper-trading data are migrated.
          </p>
        </div>
        <Button variant="ghost" className="mt-5" onClick={() => navigate("/demo")}>Open public demo</Button>
      </section>
    </main>
  );
}
