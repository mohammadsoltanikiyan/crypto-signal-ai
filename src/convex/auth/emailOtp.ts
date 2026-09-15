import { Email } from "@convex-dev/auth/providers/Email";
import axios from "axios";
import { RandomReader, generateRandomString } from "@oslojs/crypto/random";

/**
 * Email OTP provider (Phase 1 auth).
 *
 * SECURITY REMEDIATION (Phase 20 prerequisite, Priority Zero):
 *   • The Freebuff email-delivery API key is NO LONGER hardcoded in source.
 *     It is read exclusively from the server-side environment variable
 *     FREEBUFF_EMAIL_API_KEY (set via the platform Keys/API-keys UI — never
 *     in client code, never returned by any Convex function).
 *   • The previous `throw new Error(JSON.stringify(error))` LEAKED the key:
 *     serializing an AxiosError includes request config + headers. Errors are
 *     now sanitized — status code and a fixed message only, never the config,
 *     never the key.
 *   • Fail-safe: if the variable is absent, sending fails with a clear,
 *     secret-free error (auth email delivery is down rather than silently
 *     insecure). NOTE for operators: the key that was previously committed to
 *     source must be REVOKED/ROTATED at the provider — removing it from the
 *     tree does not un-leak history or past release archives.
 */
export const emailOtp = Email({
  id: "email-otp",
  maxAge: 60 * 15, // 15 minutes
  async generateVerificationToken() {
    const random: RandomReader = {
      read(bytes: Uint8Array) {
        crypto.getRandomValues(bytes);
      },
    };
    const alphabet = "0123456789";
    return generateRandomString(random, alphabet, 6);
  },
  async sendVerificationRequest({ identifier: email, token }) {
    const apiKey = process.env.FREEBUFF_EMAIL_API_KEY;
    if (!apiKey) {
      throw new Error(
        "Email delivery is not configured: FREEBUFF_EMAIL_API_KEY is not set on the server environment.",
      );
    }
    try {
      await axios.post(
        "https://auth.freebuff.app/send_otp",
        {
          to: email,
          otp: token,
          appName: process.env.VLY_APP_NAME || "a freebuff.com application",
        },
        {
          headers: {
            "x-api-key": apiKey,
          },
        },
      );
    } catch (error) {
      // Sanitized: NEVER serialize the Axios error (it embeds request headers
      // and would leak the API key into logs). Status code + fixed text only.
      const status =
        axios.isAxiosError(error) && error.response
          ? `status ${error.response.status}`
          : "no response";
      throw new Error(`Email delivery failed (${status}).`);
    }
  },
});
