import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@/components/ui/input-otp";
import { Brand, BrandTile } from "@/components/Brand";
import { useAuth } from "@/hooks/use-auth";
import { ArrowLeft, ArrowRight, Loader2, Mail, ShieldCheck, UserX } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";

interface AuthProps {
  redirectAfterAuth?: string;
}

function resolveRedirectAfterAuth(
  returnTo: string | null,
  fallback = "/dashboard",
) {
  if (returnTo?.startsWith("/") && !returnTo.startsWith("//")) {
    return returnTo;
  }
  return fallback;
}

function Auth({ redirectAfterAuth }: AuthProps = {}) {
  const { isLoading: authLoading, isAuthenticated, signIn } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirect = resolveRedirectAfterAuth(
    searchParams.get("returnTo"),
    redirectAfterAuth,
  );
  const [step, setStep] = useState<"signIn" | { email: string }>("signIn");
  const [otp, setOtp] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      navigate(redirect);
    }
  }, [authLoading, isAuthenticated, navigate, redirect]);

  const handleEmailSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    try {
      const formData = new FormData(event.currentTarget);
      await signIn("email-otp", formData);
      setStep({ email: formData.get("email") as string });
      setIsLoading(false);
    } catch (e) {
      console.error("Email sign-in error:", e);
      setError(
        e instanceof Error
          ? e.message
          : "Failed to send verification code. Please try again.",
      );
      setIsLoading(false);
    }
  };

  const handleOtpSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    try {
      const formData = new FormData(event.currentTarget);
      await signIn("email-otp", formData);
      navigate(redirect);
    } catch (e) {
      console.error("OTP verification error:", e);
      setError("The verification code you entered is incorrect.");
      setIsLoading(false);
      setOtp("");
    }
  };

  const handleGuestLogin = async () => {
    setIsLoading(true);
    setError(null);
    try {
      await signIn("anonymous");
      navigate(redirect);
    } catch (e) {
      console.error("Guest login error:", e);
      setError(
        `Failed to sign in as guest: ${e instanceof Error ? e.message : "Unknown error"}`,
      );
      setIsLoading(false);
    }
  };

  return (
    <main className="relative flex min-h-screen flex-col overflow-hidden bg-background text-foreground">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[520px] bg-[radial-gradient(ellipse_55%_55%_at_50%_0%,rgba(198,166,107,0.13),transparent_70%)]"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-[0.05]"
        style={{
          backgroundImage:
            "linear-gradient(to right, var(--foreground) 1px, transparent 1px), linear-gradient(to bottom, var(--foreground) 1px, transparent 1px)",
          backgroundSize: "52px 52px",
          maskImage: "radial-gradient(ellipse 70% 60% at 50% 20%, black 20%, transparent 100%)",
          WebkitMaskImage:
            "radial-gradient(ellipse 70% 60% at 50% 20%, black 20%, transparent 100%)",
        }}
      />

      <header className="relative z-10 mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-4 sm:px-6">
        <button onClick={() => navigate("/")} className="text-left">
          <Brand />
        </button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => navigate("/")}
          className="h-8 gap-1.5 rounded-lg text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" /> Back home
        </Button>
      </header>

      <div className="relative z-10 flex flex-1 items-center justify-center px-4 py-10">
        <div className="grid w-full max-w-4xl overflow-hidden rounded-2xl border border-border/70 bg-card/75 shadow-2xl shadow-black/40 lg:grid-cols-[1fr_1.05fr]">
          {/* Left rail */}
          <div className="relative hidden flex-col justify-between border-r border-border/60 bg-gradient-to-b from-primary/[0.09] via-transparent to-transparent p-8 lg:flex">
            <div>
              <span className="inline-flex items-center gap-2 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-[10px] font-medium uppercase tracking-[0.14em] text-primary">
                <ShieldCheck className="size-3.5" /> Account access
              </span>
              <h2 className="mt-5 text-2xl font-semibold leading-tight tracking-tight">
                Your watchlist, scans and paper ledger — synced to your account.
              </h2>
              <p className="mt-3 text-sm leading-6 text-muted-foreground">
                Sign in with a one-time email code, or start a guest session and try the live
                terminal right away.
              </p>
            </div>
            <ul className="space-y-3 text-xs text-muted-foreground">
              {[
                "Every scan and paper fill is user-scoped",
                "Adaptive weights learn from your graded signals",
                "Action ledger with latency and error tracking",
              ].map((line) => (
                <li key={line} className="flex items-start gap-2">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
                  {line}
                </li>
              ))}
            </ul>
          </div>

          {/* Form */}
          <div className="p-6 sm:p-8">
            <div className="mb-6 flex items-center gap-3 lg:hidden">
              <BrandTile />
              <span className="text-[15px] font-semibold tracking-tight">SignalDesk</span>
            </div>

            {step === "signIn" ? (
              <>
                <h1 className="text-xl font-semibold tracking-tight">Access the terminal</h1>
                <p className="mt-1.5 text-sm text-muted-foreground">
                  Enter your email to log in or sign up. We send a 6-digit code.
                </p>

                <form onSubmit={handleEmailSubmit} className="mt-6">
                  <label
                    htmlFor="auth-email"
                    className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground"
                  >
                    Email address
                  </label>
                  <div className="relative mt-2">
                    <Mail className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="auth-email"
                      name="email"
                      placeholder="name@example.com"
                      type="email"
                      className="h-10 rounded-lg border-border/70 bg-background/40 pl-9 text-sm"
                      disabled={isLoading}
                      required
                    />
                  </div>
                  {error && <p className="mt-2 text-sm text-gate-block">{error}</p>}
                  <Button
                    type="submit"
                    disabled={isLoading}
                    className="mt-3 h-10 w-full gap-2 rounded-lg text-sm shadow-lg shadow-primary/20"
                  >
                    {isLoading ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <>
                        Send verification code <ArrowRight className="size-4" />
                      </>
                    )}
                  </Button>

                  <div className="my-5 flex items-center gap-3">
                    <span className="h-px flex-1 bg-border/70" />
                    <span className="text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
                      Or
                    </span>
                    <span className="h-px flex-1 bg-border/70" />
                  </div>

                  <Button
                    type="button"
                    variant="outline"
                    className="h-10 w-full gap-2 rounded-lg border-border/70 bg-background/40 text-sm"
                    onClick={handleGuestLogin}
                    disabled={isLoading}
                  >
                    <UserX className="size-4" />
                    Continue as guest
                  </Button>
                  <p className="mt-2 text-center text-[11px] leading-5 text-muted-foreground">
                    Guest sessions are anonymous and tied to this browser until you sign out.
                  </p>
                </form>
              </>
            ) : (
              <>
                <h1 className="text-xl font-semibold tracking-tight">Check your email</h1>
                <p className="mt-1.5 text-sm text-muted-foreground">
                  We sent a 6-digit code to <span className="text-foreground">{step.email}</span>
                </p>

                <form onSubmit={handleOtpSubmit} className="mt-6">
                  <input type="hidden" name="email" value={step.email} />
                  <input type="hidden" name="code" value={otp} />

                  <div className="flex justify-center">
                    <InputOTP
                      value={otp}
                      onChange={setOtp}
                      maxLength={6}
                      disabled={isLoading}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && otp.length === 6 && !isLoading) {
                          const form = (e.target as HTMLElement).closest("form");
                          if (form) form.requestSubmit();
                        }
                      }}
                    >
                      <InputOTPGroup>
                        {Array.from({ length: 6 }).map((_, index) => (
                          <InputOTPSlot key={index} index={index} />
                        ))}
                      </InputOTPGroup>
                    </InputOTP>
                  </div>
                  {error && (
                    <p className="mt-3 text-center text-sm text-gate-block">{error}</p>
                  )}
                  <p className="mt-4 text-center text-xs text-muted-foreground">
                    Didn't receive a code?{" "}
                    <button
                      type="button"
                      onClick={() => {
                        setStep("signIn");
                        setError(null);
                        setOtp("");
                      }}
                      className="font-medium text-primary underline-offset-4 hover:underline"
                    >
                      Try again
                    </button>
                  </p>
                  <Button
                    type="submit"
                    className="mt-4 h-10 w-full gap-2 rounded-lg text-sm shadow-lg shadow-primary/20"
                    disabled={isLoading || otp.length !== 6}
                  >
                    {isLoading ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        Verifying…
                      </>
                    ) : (
                      <>
                        Verify code <ArrowRight className="size-4" />
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setStep("signIn");
                      setError(null);
                      setOtp("");
                    }}
                    disabled={isLoading}
                    className="mt-2 h-9 w-full rounded-lg text-xs text-muted-foreground hover:text-foreground"
                  >
                    Use different email
                  </Button>
                </form>
              </>
            )}
          </div>
        </div>
      </div>

      <footer className="relative z-10 mx-auto w-full max-w-6xl px-4 pb-6 text-center text-[11px] text-muted-foreground sm:px-6">
        Secured by{" "}
        <a
          href="https://freebuff.com"
          target="_blank"
          rel="noopener noreferrer"
          className="underline-offset-4 hover:text-primary hover:underline"
        >
          freebuff.com
        </a>{" "}
        · Public market data only · Not financial advice
      </footer>
    </main>
  );
}

export default function AuthPage(props: AuthProps) {
  return (
    <Suspense>
      <Auth {...props} />
    </Suspense>
  );
}
