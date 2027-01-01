"use client";

import { useEffect, useState } from "react";
import { authedFetch } from "@/lib/apiClient";
import { useAuth } from "@/context/AuthContext";

export function useMarketplaceAccess() {
  const { user, loading } = useAuth();
  const [state, setState] = useState({ mode: "approved", allowed: false, loading: true });
  useEffect(() => {
    let live = true;
    if (loading) return () => { live = false; };
    if (!user) {
      // The auth context changed, so reset the request state before another fetch.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setState({ mode: "approved", allowed: false, loading: false });
      return () => { live = false; };
    }
    authedFetch("/api/marketplace/access", { cache: "no-store" })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error("Could not load marketplace access")))
      .then((data) => { if (live) setState({ mode: data.mode, allowed: data.allowed === true, loading: false }); })
      .catch(() => { if (live) setState({ mode: "approved", allowed: false, loading: false }); });
    return () => { live = false; };
  }, [loading, user?.id]);
  return { ...state, signedIn: Boolean(user), authLoading: loading };
}
