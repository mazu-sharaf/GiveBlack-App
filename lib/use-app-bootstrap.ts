import { useEffect, useRef, useState } from "react";
import type { Href } from "expo-router";
import { useAuth } from "@/context/AuthContext";
import { hasCompletedOnboarding } from "@/lib/onboarding-storage";
import { loadDonationIntent } from "@/lib/donation-intent";

export function useAppBootstrap() {
  const { isAuthenticated, isLoading, user, guestLogin } = useAuth();
  const [ready, setReady] = useState(false);
  const [seenOnboarding, setSeenOnboarding] = useState(false);
  const [donorHomeHref, setDonorHomeHref] = useState<Href>("/(tabs)");
  const guestStartedRef = useRef(false);

  useEffect(() => {
    if (isLoading) return;

    if (isAuthenticated && user) {
      if (user.type === "charity") {
        setReady(true);
        return;
      }

      let active = true;
      void (async () => {
        try {
          const intent = await loadDonationIntent();
          if (!active) return;
          if (intent?.pendingSafariCheckout && intent.orgId) {
            const qp = new URLSearchParams();
            if (intent.campaignId) qp.set("campaignId", intent.campaignId);
            if (intent.amount != null) qp.set("amount", String(intent.amount));
            const qs = qp.toString();
            setDonorHomeHref(`/donate/${intent.orgId}${qs ? `?${qs}` : ""}` as Href);
          } else {
            setDonorHomeHref("/(tabs)");
          }
        } finally {
          if (active) setReady(true);
        }
      })();

      return () => {
        active = false;
      };
    }

    if (guestStartedRef.current) return;
    guestStartedRef.current = true;
    void hasCompletedOnboarding().then(async (seen) => {
      setSeenOnboarding(seen);
      if (seen) {
        try {
          await guestLogin();
        } catch (e) {
          console.log("Guest bootstrap failed:", e instanceof Error ? e.message : String(e));
        } finally {
          setReady(true);
        }
        return;
      }
      setReady(true);
    });
  }, [isLoading, isAuthenticated, user, guestLogin]);

  return {
    ready: !isLoading && ready,
    seenOnboarding,
    donorHomeHref,
  };
}
