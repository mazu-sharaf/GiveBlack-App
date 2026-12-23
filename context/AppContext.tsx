import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { Image as ExpoImage } from "expo-image";
import { apiPatch, getApiUrl } from "@/lib/query-client";
import { isNetworkOnline } from "@/lib/use-network-online";
import { useAuth } from "./AuthContext";

export interface AppNotification {
  id: string;
  title: string;
  message: string;
  type: "success" | "info" | "new" | "warning";
  read: boolean;
  created_at: string;
}

export interface Organization {
  id: string;
  name: string;
  description?: string;
  raised: number;
  goal: number;
  donor_count?: number;
  donorCount?: number;
  categoryId?: string;
  category_id?: string;
  featured?: boolean;
  image_url?: string;
  imageUrl?: string;
  thumbnail_url?: string;
  thumbnailUrl?: string;
  initials?: string;
  image_color?: string;
  imageColor?: string;
}

export interface Campaign {
  id: string;
  title: string;
  description?: string;
  story?: string;
  about?: string;
  mainImageUrl?: string;
  location?: string;
  featured?: boolean;
  goal: number;
  raised: number;
  donorCount: number;
  status: string;
  organizationId: string;
  orgName: string;
  orgImageUrl?: string;
  orgInitials?: string;
  orgImageColor?: string;
  orgVerified?: boolean;
  categoryId?: string;
  createdAt?: string;
}

export interface Category {
  id: string;
  name: string;
  icon?: string;
  color?: string;
  count?: number;
  image_url?: string;
  imageUrl?: string;
  /** App category list: circle background behind image / letter */
  iconBgColor?: string;
  /** App category list: circle border */
  iconBorderColor?: string;
}

const FAVORITES_KEY = "giveblack_favorites";
const LAST_ROUTE_KEY = "giveblack_last_route";
const FEED_CACHE_KEY = "giveblack_feed_cache_v1";

type FeedCache = {
  organizations: Organization[];
  campaigns: Campaign[];
  categories: Category[];
  savedAt: number;
};

async function loadFeedCache(): Promise<FeedCache | null> {
  try {
    const raw = await AsyncStorage.getItem(FEED_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FeedCache;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      organizations: Array.isArray(parsed.organizations) ? parsed.organizations : [],
      campaigns: Array.isArray(parsed.campaigns) ? parsed.campaigns : [],
      categories: Array.isArray(parsed.categories) ? parsed.categories : [],
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
    };
  } catch {
    return null;
  }
}

async function saveFeedCache(payload: Omit<FeedCache, "savedAt">) {
  try {
    const data: FeedCache = { ...payload, savedAt: Date.now() };
    await AsyncStorage.setItem(FEED_CACHE_KEY, JSON.stringify(data));
  } catch {
    // non-fatal
  }
}

function feedHasContent(
  campaigns: Campaign[],
  categories: Category[],
  organizations: Organization[]
): boolean {
  return campaigns.length > 0 || categories.length > 0 || organizations.length > 0;
}

interface AppContextValue {
  organizations: Organization[];
  campaigns: Campaign[];
  categories: Category[];
  favorites: string[];
  isFavorite: (id: string) => boolean;
  toggleFavorite: (id: string) => void;
  totalDonated: number;
  walletBalance: number;
  /** True only when the last fetch failed AND cached feed data exists to show. */
  isOffline: boolean;
  /** First feed fetch still in progress (home should show loading, not empty). */
  isLoadingFeed: boolean;
  userProfile: { fullName?: string; pinHash?: string; [key: string]: unknown };
  updateProfile: (data: Partial<{ fullName?: string; [key: string]: unknown }>) => void;
  setPinHash: (hash: string | null) => Promise<void> | void;
  transactions: Array<{
    id: string;
    amount: number;
    title?: string;
    type?: string;
    date?: string;
    org_name?: string;
    [key: string]: unknown;
  }>;
  notifications: AppNotification[];
  unreadNotificationCount: number;
  markNotificationRead: (id: string) => Promise<void>;
  topUpWallet: (amount: number, paymentMethodId?: string) => Promise<boolean>;
  savedCards: Array<{ id: string; last4?: string; [key: string]: unknown }>;
  addCard: (card: { last4?: string; [key: string]: unknown }) => void;
  verifyPin: (pin: string) => Promise<boolean>;
  refresh: () => Promise<void>;
  lastMeaningfulRoute: string | null;
  setLastMeaningfulRoute: (route: string | null) => void;
}

const AppContext = createContext<AppContextValue | undefined>(undefined);

const AVATAR_COLORS = [
  "#1cbf72", "#1565C0", "#6A1B9A", "#1cbf72", "#BF360C",
  "#4527A0", "#AD1457", "#37474F", "#558B2F", "#0277BD",
];

function getInitialsFromName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  const skip = new Set(["of", "for", "the", "and", "in", "at", "a", "an", "to"]);
  const words = trimmed.split(/\s+/).filter((w) => w.length > 0 && !skip.has(w.toLowerCase()));
  if (words.length === 0) return trimmed.slice(0, 2).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function getAvatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

function getImgBase(): string {
  const envUrl = (process.env.EXPO_PUBLIC_API_URL || "").replace(/\/+$/, "");
  if (Platform.OS === "web" && typeof window !== "undefined") {
    if (envUrl && !envUrl.includes("localhost")) return envUrl;
    const host = window.location.hostname;
    const protocol = window.location.protocol;
    return `${protocol}//${host}:5000`;
  }
  return envUrl;
}

function resolveImg(url: unknown): string | undefined {
  if (url == null) return undefined;
  const s = String(url);
  if (!s) return undefined;
  if (s.startsWith("http://") || s.startsWith("https://")) return s;
  const base = getImgBase();
  const path = s.startsWith("/") ? s : `/${s}`;

  // Uploads are served at site-root `/uploads/*` (nginx proxies to API).
  // `EXPO_PUBLIC_API_URL` is usually `https://giveblackapp.com/app` for JSON routes,
  // so do NOT prefix uploads with `/app` or images 404/blank.
  if (path.startsWith("/uploads/")) {
    const siteRoot = base.replace(/\/app\/?$/, "").replace(/\/$/, "");
    return `${siteRoot}${path}`;
  }

  return `${base}${path}`;
}

function normalizeOrg(raw: Record<string, unknown>): Organization {
  return {
    id: String(raw.id),
    name: String(raw.name ?? ""),
    description: raw.description != null ? String(raw.description) : undefined,
    raised: Number(raw.raised ?? 0),
    goal: Number(raw.goal ?? 0),
    donor_count: raw.donor_count != null ? Number(raw.donor_count) : undefined,
    donorCount: raw.donor_count != null ? Number(raw.donor_count) : (raw.donorCount != null ? Number(raw.donorCount) : undefined),
    categoryId: raw.category_id != null ? String(raw.category_id) : raw.categoryId != null ? String(raw.categoryId) : undefined,
    category_id: raw.category_id != null ? String(raw.category_id) : undefined,
    featured: Boolean(raw.featured),
    image_url: resolveImg(raw.image_url),
    imageUrl: resolveImg(raw.image_url ?? raw.imageUrl),
    thumbnail_url: resolveImg(raw.thumbnail_url),
    thumbnailUrl: resolveImg(raw.thumbnail_url ?? raw.thumbnailUrl),
    initials: raw.initials != null ? String(raw.initials) : getInitialsFromName(String(raw.name ?? "")),
    image_color: raw.image_color != null ? String(raw.image_color) : getAvatarColor(String(raw.id ?? raw.name ?? "")),
    imageColor: raw.image_color != null ? String(raw.image_color) : raw.imageColor != null ? String(raw.imageColor) : getAvatarColor(String(raw.id ?? raw.name ?? "")),
  };
}

function normalizeCampaign(raw: Record<string, unknown>): Campaign {
  return {
    id: String(raw.id),
    title: String(raw.title ?? ""),
    description: raw.description != null ? String(raw.description) : undefined,
    story: raw.story != null ? String(raw.story) : undefined,
    about: raw.about != null ? String(raw.about) : undefined,
    featured: Boolean(raw.featured),
    mainImageUrl: resolveImg(raw.main_image_url),
    location: raw.location != null ? String(raw.location) : undefined,
    goal: Number(raw.goal ?? 0),
    raised: Number(raw.raised ?? 0),
    donorCount: Number(raw.donor_count ?? 0),
    status: String(raw.status ?? "active"),
    organizationId: String(raw.organization_id ?? ""),
    orgName: String(raw.org_name ?? ""),
    orgImageUrl: resolveImg(raw.org_image_url),
    orgInitials: raw.org_initials != null ? String(raw.org_initials) : undefined,
    orgImageColor: raw.org_image_color != null ? String(raw.org_image_color) : undefined,
    orgVerified: raw.org_verified != null ? Boolean(raw.org_verified) : undefined,
    categoryId: raw.category_id != null ? String(raw.category_id) : undefined,
    createdAt: raw.created_at != null ? String(raw.created_at) : undefined,
  };
}

/** Accept snake_case or camelCase from API; normalize hex for React Native. */
function pickHexColor(raw: Record<string, unknown>, snake: string, camel: string): string | undefined {
  const v = raw[snake] ?? raw[camel];
  if (v == null) return undefined;
  let s = String(v).trim();
  if (!s) return undefined;
  if (!s.startsWith("#")) {
    if (/^[0-9a-fA-F]{6}$/.test(s)) s = `#${s}`;
    else if (/^[0-9a-fA-F]{3}$/.test(s)) s = `#${s}`;
  }
  return s;
}

function normalizeCat(raw: Record<string, unknown>): Category {
  const img = resolveImg(raw.image_url ?? raw.imageUrl);
  return {
    id: String(raw.id),
    name: String(raw.name ?? ""),
    icon: raw.icon != null ? String(raw.icon) : undefined,
    color: raw.color != null ? String(raw.color).trim() : undefined,
    count: raw.count != null ? Number(raw.count) : undefined,
    image_url: raw.image_url != null ? String(raw.image_url) : undefined,
    imageUrl: img,
    iconBgColor: pickHexColor(raw, "icon_bg_color", "iconBgColor"),
    iconBorderColor: pickHexColor(raw, "icon_border_color", "iconBorderColor"),
  };
}

const NOTIF_TYPES = new Set(["success", "info", "new", "warning"]);

function normalizeNotification(raw: Record<string, unknown>): AppNotification {
  const t = String(raw.type ?? "info");
  const type = NOTIF_TYPES.has(t) ? (t as AppNotification["type"]) : "info";
  return {
    id: String(raw.id ?? ""),
    title: String(raw.title ?? ""),
    message: String(raw.message ?? ""),
    type,
    read: Boolean(raw.read),
    created_at: String(raw.created_at ?? new Date().toISOString()),
  };
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const { user, session, refreshDonationSummary, fetchWithAuth, donationSummary } = useAuth();
  const userId = user?.id || "guest";
  
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [walletBalance, setWalletBalance] = useState(0);
  const [isOffline, setIsOffline] = useState(false);
  const [isLoadingFeed, setIsLoadingFeed] = useState(true);
  const feedHasContentRef = useRef(false);
  const [userProfile, setUserProfile] = useState<{ fullName?: string; pinHash?: string; [key: string]: unknown }>({});
  const [transactions, setTransactions] = useState<
    Array<{ id: string; amount: number; title?: string; type?: string; date?: string; org_name?: string; [key: string]: unknown }>
  >([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [savedCards, setSavedCards] = useState<Array<{ id: string; last4?: string; [key: string]: unknown }>>([]);
  const [lastMeaningfulRoute, setLastMeaningfulRouteState] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const stored = await AsyncStorage.getItem(LAST_ROUTE_KEY);
        if (stored) setLastMeaningfulRouteState(stored);
      } catch {}
    })();
  }, []);

  const setLastMeaningfulRoute = useCallback((route: string | null) => {
    setLastMeaningfulRouteState(route);
    if (route == null) {
      AsyncStorage.removeItem(LAST_ROUTE_KEY).catch(() => {});
    } else {
      AsyncStorage.setItem(LAST_ROUTE_KEY, route).catch(() => {});
    }
  }, []);

  const profileKey = `giveblack_profile_${userId}`;

  useEffect(() => {
    let cancelled = false;
    // Start clean so one account never inherits another account's name or PIN on a shared device.
    setUserProfile({});
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(profileKey);
        if (raw && !cancelled) {
          const saved = JSON.parse(raw);
          setUserProfile((prev) => ({ ...saved, ...prev }));
        }
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [profileKey]);

  // User-specific favorites key
  const favoritesKey = `${FAVORITES_KEY}_${userId}`;

  const loadFavorites = useCallback(async () => {
    try {
      const raw = await AsyncStorage.getItem(favoritesKey);
      const list = raw ? (JSON.parse(raw) as string[]) : [];
      setFavorites(Array.isArray(list) ? list : []);
    } catch {
      setFavorites([]);
    }
  }, [favoritesKey]);

  const saveFavorites = useCallback((list: string[]) => {
    setFavorites(list);
    AsyncStorage.setItem(favoritesKey, JSON.stringify(list));
  }, [favoritesKey]);

  // Reload favorites when user changes
  useEffect(() => {
    loadFavorites();
  }, [userId, loadFavorites]);

  const prevUserIdRef = useRef<string | null | undefined>(undefined);

  // Clear last browsed route on explicit login (guest → authenticated) and on
  // explicit logout (authenticated → guest/unauthenticated). Skip the very first
  // render (prevId === undefined) so a cold-start with an existing session does
  // not erase a persisted route unnecessarily.
  useEffect(() => {
    const prevId = prevUserIdRef.current;
    const currId = user?.id ?? null;
    prevUserIdRef.current = currId;

    if (prevId === undefined) return;

    const wasAuthenticated = prevId != null && prevId !== "guest";
    const isNowGuestOrOut = currId == null || currId === "guest";
    const justLoggedIn = currId != null && currId !== "guest" && (prevId == null || prevId === "guest");

    if (justLoggedIn || (wasAuthenticated && isNowGuestOrOut)) {
      setLastMeaningfulRoute(null);
    }
  }, [user?.id, setLastMeaningfulRoute]);

  const accessToken = session?.accessToken;

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const cached = await loadFeedCache();
      if (!mounted || !cached) {
        return;
      }
      setOrganizations(cached.organizations);
      setCampaigns(cached.campaigns);
      setCategories(cached.categories);
      feedHasContentRef.current = feedHasContent(
        cached.campaigns,
        cached.categories,
        cached.organizations
      );
    })();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    feedHasContentRef.current = feedHasContent(campaigns, categories, organizations);
  }, [campaigns, categories, organizations]);

  const refresh = useCallback(async () => {
    const base = getApiUrl().replace(/\/$/, "");
    if (!accessToken) {
      setNotifications([]);
      setTransactions([]);
    }
    try {
      const pubPromise = Promise.all([
        fetch(`${base}/api/organizations`),
        fetch(`${base}/api/campaigns`),
        fetch(`${base}/api/categories`),
      ]);
      const authPromise = accessToken
        ? Promise.all([
            fetchWithAuth("/api/notifications"),
            fetchWithAuth("/api/account/transactions"),
          ])
        : Promise.resolve<[null, null]>([null, null]);

      const [[orgRes, campRes, catRes], authPair] = await Promise.all([pubPromise, authPromise]);
      const [notifRes, txRes] = authPair;

      let nextOrganizations: Organization[] = [];
      let nextCampaigns: Campaign[] = [];
      let nextCategories: Category[] = [];

      if (orgRes.ok) {
        const data: Record<string, unknown> = await orgRes.json();
        const list = Array.isArray(data) ? data : Array.isArray(data.organizations) ? data.organizations : Array.isArray(data.data) ? data.data : [];
        nextOrganizations = (list as Record<string, unknown>[]).map(normalizeOrg);
        setOrganizations(nextOrganizations);
      }

      if (campRes.ok) {
        const data: Record<string, unknown> = await campRes.json();
        const list = Array.isArray(data) ? data : Array.isArray(data.campaigns) ? data.campaigns : Array.isArray(data.data) ? data.data : [];
        nextCampaigns = (list as Record<string, unknown>[]).map(normalizeCampaign);
        setCampaigns(nextCampaigns);
      }

      if (catRes.ok) {
        const data: Record<string, unknown> = await catRes.json();
        const list = Array.isArray(data) ? data : Array.isArray(data.categories) ? data.categories : Array.isArray(data.data) ? data.data : [];
        const normalized = (list as Record<string, unknown>[]).map(normalizeCat);
        nextCategories = normalized;
        setCategories(normalized);
        const imageUrls = normalized.map((c) => c.imageUrl).filter((u): u is string => !!u);
        if (imageUrls.length > 0) {
          ExpoImage.prefetch(imageUrls, { cachePolicy: "disk" }).catch(() => {});
        }
      }

      if (notifRes?.ok) {
        const data = await notifRes.json() as { notifications: Record<string, unknown>[] };
        const list = Array.isArray(data.notifications) ? data.notifications : [];
        setNotifications(list.map((n) => normalizeNotification(n)));
      }

      if (txRes?.ok) {
        const data = await txRes.json() as {
          transactions?: Array<{
            id: string;
            amount: number;
            title?: string;
            type?: string;
            date?: string;
            org_name?: string;
            [key: string]: unknown;
          }>;
        };
        const normalized = Array.isArray(data.transactions)
          ? data.transactions.map((t) => ({
              ...t,
              id: String(t.id ?? ""),
              amount: Number(t.amount ?? 0),
              title: String(t.title ?? "Transaction"),
              type: t.type ? String(t.type) : "transaction",
              date: t.date ? String(t.date) : new Date().toISOString(),
              org_name: t.org_name ? String(t.org_name) : undefined,
            }))
          : [];
        setTransactions(normalized);
      }

      const gotLiveFeed = orgRes.ok || campRes.ok || catRes.ok;
      if (gotLiveFeed) {
        // A partial failure must not overwrite good cached data with empty lists.
        if (orgRes.ok && campRes.ok && catRes.ok) {
          await saveFeedCache({
            organizations: nextOrganizations,
            campaigns: nextCampaigns,
            categories: nextCategories,
          });
          feedHasContentRef.current = feedHasContent(nextCampaigns, nextCategories, nextOrganizations);
        }
        setIsOffline(false);
      } else if (!feedHasContentRef.current) {
        setIsOffline(false);
      }
    } catch {
      setIsOffline(feedHasContentRef.current);
    } finally {
      setIsLoadingFeed(false);
      await refreshDonationSummary();
    }
  }, [accessToken, refreshDonationSummary, fetchWithAuth]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (Platform.OS === "web") return;
    const wasOnlineRef = { current: null as boolean | null };
    void NetInfo.fetch().then((state) => {
      wasOnlineRef.current = isNetworkOnline(state);
    });
    const unsubscribe = NetInfo.addEventListener((state) => {
      const online = isNetworkOnline(state);
      if (wasOnlineRef.current === false && online) {
        setIsLoadingFeed(true);
        void refresh();
      }
      wasOnlineRef.current = online;
    });
    return () => unsubscribe();
  }, [refresh]);

  useEffect(() => {
    const wsBase = getApiUrl().replace(/\/$/, "");
    const wsUrl = wsBase.replace(/^http/, "ws");
    // Public realtime channel for campaign updates.
    const socket = new WebSocket(`${wsUrl}/ws?channels=campaign_updates&token=public`);
    wsRef.current = socket;
    socket.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as { channel?: string };
        if (payload.channel === "campaign_updates") {
          void refresh();
        }
      } catch {
        // ignore malformed payloads
      }
    };
    const poll = setInterval(() => {
      void refresh();
    }, 30000);
    return () => {
      clearInterval(poll);
      socket.close();
      wsRef.current = null;
    };
  }, [refresh]);

  const markNotificationRead = useCallback(
    async (id: string) => {
      if (!accessToken || !id) return;
      let snapshotForRevert: AppNotification[] | null = null;
      setNotifications((p) => {
        const target = p.find((n) => n.id === id);
        if (!target || target.read) return p;
        snapshotForRevert = p;
        return p.map((n) => (n.id === id ? { ...n, read: true } : n));
      });
      if (snapshotForRevert === null) return;
      try {
        await apiPatch<{ success?: boolean }>(
          `/api/notifications/${encodeURIComponent(id)}/read`,
          {},
          accessToken
        );
      } catch {
        setNotifications(snapshotForRevert);
      }
    },
    [accessToken]
  );

  const unreadNotificationCount = notifications.filter((n) => !n.read).length;

  const isFavorite = useCallback((orgId: string) => favorites.includes(orgId), [favorites]);
  const toggleFavorite = useCallback((orgId: string) => {
    saveFavorites(
      favorites.includes(orgId) ? favorites.filter((id) => id !== orgId) : [...favorites, orgId]
    );
  }, [favorites, saveFavorites]);

  const txTotal = transactions.reduce((sum, t) => sum + Number(t.amount || 0), 0);
  const totalDonated =
    user?.type === "donor" && donationSummary != null
      ? donationSummary.total_amount_cents / 100
      : txTotal;

  const value: AppContextValue = {
    organizations,
    campaigns,
    categories,
    favorites,
    isFavorite,
    toggleFavorite,
    totalDonated,
    walletBalance,
    isOffline,
    isLoadingFeed,
    userProfile,
    updateProfile: (data) => {
      setUserProfile((prev) => {
        const updated = { ...prev, ...data };
        AsyncStorage.setItem(profileKey, JSON.stringify(updated)).catch(() => {});
        return updated;
      });
    },
    setPinHash: async (pin: string | null) => {
      const hash = pin ? btoa(pin) : null;
      setUserProfile((prev) => {
        const updated = { ...prev, pinHash: hash || undefined };
        AsyncStorage.setItem(profileKey, JSON.stringify(updated)).catch(() => {});
        return updated;
      });
    },
    transactions,
    notifications,
    unreadNotificationCount,
    markNotificationRead,
    topUpWallet: async (amount: number) => {
      setWalletBalance((prev) => prev + amount);
      setTransactions((prev) => [
        { id: String(Date.now()), amount, title: "Wallet top-up", type: "topup", date: new Date().toISOString() },
        ...prev,
      ]);
      return true;
    },
    savedCards,
    addCard: (card) => setSavedCards((c) => [...c, { id: String(Date.now()), ...card }]),
    verifyPin: async (pin: string) => {
      if (!userProfile.pinHash) return true;
      return btoa(pin) === userProfile.pinHash;
    },
    refresh,
    lastMeaningfulRoute,
    setLastMeaningfulRoute,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (ctx === undefined) throw new Error("useApp must be used within AppProvider");
  return ctx;
}
