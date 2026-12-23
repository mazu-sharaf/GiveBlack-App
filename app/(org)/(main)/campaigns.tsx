import React, { useState, useCallback, useEffect } from "react";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Pressable,
  ActivityIndicator,
  RefreshControl,
  TextInput,
  Modal,
  Alert,
  Platform,
  KeyboardAvoidingView,
  useWindowDimensions,
  Share,
} from "react-native";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import * as Clipboard from "expo-clipboard";
import { useSafeInsets } from "@/lib/safe-area";
import { useThemeColors } from "@/context/ThemeContext";
import { useAuth } from "@/context/AuthContext";
import { getApiUrl } from "@/lib/query-client";
import { resolveImageUrl } from "@/lib/resolve-image-url";
import { getCampaignShareUrl } from "@/lib/campaign-share-url";
import { Ionicons } from "@expo/vector-icons";
import RatingModal from "@/components/RatingModal";

interface Campaign {
  id: string;
  title: string;
  description: string;
  story: string;
  about: string;
  status: string;
  goal: number;
  raised: number;
  image_url?: string;
  location?: string;
}

interface SubData {
  org_id: string | null;
  subscription: {
    tier: string;
    limits: { max_community_campaigns: number; max_goal_per_campaign: number };
  };
  community_campaign_count: number;
  organization_campaign_count: number;
}

const INITIAL_FORM = {
  title: "",
  description: "",
  goal: "",
  location: "",
  image_url: "",
  story: "",
  about: "",
};

const SCREEN_H_PAD = 20;
const CARD_INNER_PAD = 14;

export default function CampaignsTab() {
  const insets = useSafeInsets();
  const { width: windowWidth } = useWindowDimensions();
  const c = useThemeColors();
  const chipPadH = windowWidth < 360 ? 10 : windowWidth < 400 ? 12 : 14;
  const chipGap = windowWidth < 360 ? 6 : 8;
  const { session, user, fetchWithAuth } = useAuth();
  const params = useLocalSearchParams<{ openCreate?: string }>();
  const router = useRouter();
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [subData, setSubData] = useState<SubData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(INITIAL_FORM);
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "active" | "draft" | "paused" | "completed" | "pending_review">("all");
  const [uploading, setUploading] = useState(false);
  const [imageMode, setImageMode] = useState<"upload" | "url">("upload");
  const [galleryImages, setGalleryImages] = useState<{ id: string; image_url: string; caption: string | null; sort_order: number }[]>([]);
  const [galleryUploading, setGalleryUploading] = useState(false);
  const [firstCampaignRatingOrgId, setFirstCampaignRatingOrgId] = useState<string | null>(null);
  const [fundraiserCamp, setFundraiserCamp] = useState<Campaign | null>(null);
  const [participants, setParticipants] = useState<
    { id: string; display_name: string; code: string; raised: number; donor_count: number; shareUrl?: string }[]
  >([]);
  const [participantsLoading, setParticipantsLoading] = useState(false);
  const [newFundraiserName, setNewFundraiserName] = useState("");
  const [newFundraiserCode, setNewFundraiserCode] = useState("");
  const [addingFundraiser, setAddingFundraiser] = useState(false);

  const base = getApiUrl().replace(/\/$/, "");

  async function openFundraisers(camp: Campaign) {
    setFundraiserCamp(camp);
    setNewFundraiserName("");
    setNewFundraiserCode("");
    setParticipantsLoading(true);
    try {
      const res = await fetchWithAuth(`/api/org/campaigns/${camp.id}/participants`, { method: "GET" });
      if (res.ok) {
        const data = await res.json();
        setParticipants(Array.isArray(data.participants) ? data.participants : []);
      } else {
        setParticipants([]);
      }
    } catch {
      setParticipants([]);
    } finally {
      setParticipantsLoading(false);
    }
  }

  async function addFundraiser() {
    if (!fundraiserCamp || !newFundraiserName.trim()) {
      Alert.alert("Name required", "Enter a display name for this fundraiser.");
      return;
    }
    setAddingFundraiser(true);
    try {
      const res = await fetchWithAuth(`/api/org/campaigns/${fundraiserCamp.id}/participants`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          display_name: newFundraiserName.trim(),
          ...(newFundraiserCode.trim() ? { code: newFundraiserCode.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        Alert.alert("Could not add fundraiser", data.error || "Please try again.");
        return;
      }
      setNewFundraiserName("");
      setNewFundraiserCode("");
      await openFundraisers(fundraiserCamp);
    } finally {
      setAddingFundraiser(false);
    }
  }

  async function copyFundraiserLink(shareUrl: string) {
    try {
      await Clipboard.setStringAsync(shareUrl);
      Alert.alert("Copied", "Personal fundraiser link copied.");
    } catch {
      Alert.alert("Copy failed", "Could not copy the link.");
    }
  }

  async function shareCampaignLink(e: any, camp: Campaign) {
    try {
      e?.stopPropagation?.();
      const url = getCampaignShareUrl(camp.id);
      await Share.share({
        message: Platform.OS === "ios" ? `Support ${camp.title} on GiveBlack!` : `Support ${camp.title} on GiveBlack! ${url}`,
        url,
        title: camp.title,
      });
    } catch {
      // no-op
    }
  }

  async function copyCampaignLink(e: any, camp: Campaign) {
    try {
      e?.stopPropagation?.();
      const url = getCampaignShareUrl(camp.id);
      await Clipboard.setStringAsync(url);
      Alert.alert("Copied", "Campaign link copied to clipboard.");
    } catch {
      Alert.alert("Copy failed", "Could not copy the campaign link.");
    }
  }

  const loadData = useCallback(async () => {
    if (!session) return;
    try {
      const [subRes, campRes] = await Promise.all([
        fetchWithAuth("/api/charity/my-subscription", { method: "GET" }),
        fetchWithAuth("/api/org/my-campaigns", { method: "GET" }),
      ]);
      if (subRes.ok) {
        const sub = await subRes.json();
        setSubData(sub);
      }
      if (campRes.ok) {
        const campJson = await campRes.json();
        setCampaigns(Array.isArray(campJson.campaigns) ? campJson.campaigns : []);
      }
    } catch (e) {
      console.log("Campaigns load error:", e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [session, fetchWithAuth]);

  useFocusEffect(
    useCallback(() => {
      if (session) loadData();
    }, [session, loadData])
  );

  const onRefresh = () => { setRefreshing(true); loadData(); };

  const maxCampaigns = subData?.subscription.limits.max_community_campaigns ?? 1;
  const maxGoal = subData?.subscription.limits.max_goal_per_campaign ?? 5000;
  const currentCount = Math.max(subData?.organization_campaign_count ?? 0, campaigns.length);
  const canCreate = maxCampaigns === 999999 || currentCount < maxCampaigns;

  const filteredCampaigns = filter === "all" ? campaigns : campaigns.filter((c) => c.status === filter);

  function formatCampaignStatus(status: string): string {
    if (status === "pending_review") return "Pending admin approval";
    return status;
  }

  function openCreate() {
    if (!canCreate) {
      Alert.alert("Campaign Limit Reached", `Your ${subData?.subscription.tier || "free"} plan allows ${maxCampaigns} campaigns. Upgrade to create more.`);
      return;
    }
    setForm(INITIAL_FORM);
    setEditingId(null);
    setImageMode("upload");
    setGalleryImages([]);
    setShowForm(true);
  }

  useEffect(() => {
    if (params.openCreate === "1" && !loading) {
      openCreate();
      router.setParams({ openCreate: undefined });
    }
  }, [params.openCreate, loading]);

  async function openEdit(camp: Campaign) {
    setForm({
      title: camp.title || "",
      description: camp.description || "",
      goal: camp.goal?.toString() || "",
      location: camp.location || "",
      image_url: camp.image_url || "",
      story: camp.story || "",
      about: camp.about || "",
    });
    setEditingId(camp.id);
    setImageMode(camp.image_url ? "url" : "upload");
    setGalleryImages([]);
    setShowForm(true);

    try {
      const res = await fetchWithAuth(`/api/org/campaign-images/${camp.id}`, { method: "GET" });
      if (res.ok) {
        const data = await res.json();
        setGalleryImages(data.images || []);
      }
    } catch (_e) {}
  }

  async function pickImage() {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: true,
      aspect: [16, 9],
      quality: 0.8,
    });

    if (result.canceled || !result.assets?.length) return;

    const asset = result.assets[0];
    setUploading(true);

    try {
      const formData = new FormData();

      if (Platform.OS === "web") {
        const response = await fetch(asset.uri);
        const blob = await response.blob();
        formData.append("file", blob, `upload.${asset.uri.split(".").pop() || "jpg"}`);
      } else {
        const uri = asset.uri;
        const ext = uri.split(".").pop() || "jpg";
        formData.append("file", {
          uri,
          name: `upload.${ext}`,
          type: asset.mimeType || `image/${ext}`,
        } as any);
      }

      const res = await fetchWithAuth("/api/upload/image?kind=campaign-cover", {
        method: "POST",
        body: formData,
      });

      if (res.ok) {
        const json = await res.json();
        setForm((f) => ({ ...f, image_url: json.url }));
        setImageMode("url");
      } else {
        const err = await res.json().catch(() => ({}));
        Alert.alert("Upload Failed", err.error || "Could not upload image");
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Something went wrong while uploading";
      Alert.alert("Upload Error", msg.includes("Session expired") ? msg : "Something went wrong while uploading");
    } finally {
      setUploading(false);
    }
  }

  async function pickGalleryImage() {
    if (galleryImages.length >= 5) {
      Alert.alert("Limit reached", "You can add up to 5 gallery images.");
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: false,
      quality: 0.8,
    });

    if (result.canceled || !result.assets?.length) return;

    const asset = result.assets[0];
    setGalleryUploading(true);

    try {
      const formData = new FormData();

      if (Platform.OS === "web") {
        const response = await fetch(asset.uri);
        const blob = await response.blob();
        formData.append("file", blob, `gallery.${asset.uri.split(".").pop() || "jpg"}`);
      } else {
        const uri = asset.uri;
        const ext = uri.split(".").pop() || "jpg";
        formData.append("file", {
          uri,
          name: `gallery.${ext}`,
          type: asset.mimeType || `image/${ext}`,
        } as any);
      }

      const uploadRes = await fetchWithAuth("/api/upload/image?kind=campaign-gallery", {
        method: "POST",
        body: formData,
      });

      if (!uploadRes.ok) {
        const err = await uploadRes.json().catch(() => ({}));
        Alert.alert("Upload Failed", err.error || "Could not upload image");
        return;
      }

      const uploadJson = (await uploadRes.json()) as { url?: unknown };
      const uploadedUrl = String(uploadJson.url ?? "").trim();
      if (!uploadedUrl) {
        Alert.alert("Upload Failed", "Upload did not return a valid URL.");
        return;
      }

      // If campaign exists, persist immediately. Otherwise stage locally and send on create.
      if (editingId) {
        const addRes = await fetchWithAuth(`/api/org/campaign-images/${editingId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            image_url: uploadedUrl,
            sort_order: galleryImages.length,
          }),
        });

        if (addRes.ok) {
          const addJson = (await addRes.json().catch(() => ({}))) as { id?: unknown };
          setGalleryImages((prev) => [
            ...prev,
            {
              id: String(addJson.id || `local:${Date.now()}`),
              image_url: uploadedUrl,
              caption: null,
              sort_order: galleryImages.length,
            },
          ]);
        } else {
          Alert.alert("Error", "Image uploaded but failed to add to gallery");
        }
      } else {
        setGalleryImages((prev) => [
          ...prev,
          {
            id: `local:${Date.now()}`,
            image_url: uploadedUrl,
            caption: null,
            sort_order: prev.length,
          },
        ]);
      }
    } catch (_e) {
      Alert.alert("Error", "Something went wrong");
    } finally {
      setGalleryUploading(false);
    }
  }

  async function removeGalleryImage(imageId: string) {
    if (imageId.startsWith("local:")) {
      setGalleryImages((prev) => prev.filter((img) => img.id !== imageId));
      return;
    }
    try {
      const res = await fetchWithAuth(`/api/org/campaign-images/${imageId}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setGalleryImages((prev) => prev.filter((img) => img.id !== imageId));
      }
    } catch (_e) {
      Alert.alert("Error", "Failed to remove image");
    }
  }

  async function saveCampaign() {
    if (!form.title.trim()) { Alert.alert("Error", "Campaign title is required"); return; }
    const goalNum = parseFloat(form.goal) || 0;
    if (goalNum <= 0) { Alert.alert("Error", "Please enter a valid goal amount"); return; }
    if (goalNum > maxGoal && maxGoal < 999999) {
      Alert.alert("Goal Exceeds Limit", `Your plan allows a maximum goal of $${maxGoal.toLocaleString()}`);
      return;
    }

    setSaving(true);
    try {
      const campaignData: Record<string, unknown> = {
        title: form.title.trim(),
        description: form.description.trim(),
        goal: goalNum,
        location: form.location.trim() || null,
        image_url: form.image_url.trim() || null,
        story: form.story.trim() || null,
        about: form.about.trim() || null,
      };
      if (!editingId && galleryImages.length) {
        campaignData.gallery = galleryImages
          .slice(0, 5)
          .map((g, i) => ({ image_url: g.image_url, caption: g.caption ?? null, sort_order: i }));
      }

      const path = editingId ? `/api/org/campaigns/${editingId}` : "/api/org/campaigns";
      const method = editingId ? "PUT" : "POST";

      const res = await fetchWithAuth(path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(campaignData),
      });

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        const apiMsg = err.error || err.message || (res.status >= 500 ? "Server error. Please try again later." : "Failed to save campaign");
        throw new Error(apiMsg);
      }

      const savedJson = (await res.json().catch(() => ({}))) as {
        is_first_campaign?: boolean;
        org_id?: string;
      };
      const orgIdForRating = savedJson.org_id || subData?.org_id;
      if (!editingId && savedJson.is_first_campaign && orgIdForRating) {
        setFirstCampaignRatingOrgId(orgIdForRating);
      }

      setShowForm(false);
      setForm(INITIAL_FORM);
      setEditingId(null);
      loadData();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Failed to save";
      Alert.alert(
        "Error",
        msg === "Unauthorized" || msg.includes("Session expired") ? "Session expired. Please sign in again." : msg
      );
    } finally {
      setSaving(false);
    }
  }

  async function updateStatus(campId: string, newStatus: string) {
    try {
      const res = await fetchWithAuth(`/api/org/campaigns/${campId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        Alert.alert("Error", err.error || "Failed to update status");
      }
      loadData();
    } catch {}
  }

  async function deleteCampaign(campId: string) {
    Alert.alert("Delete Campaign", "Are you sure? This cannot be undone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          try {
            const res = await fetchWithAuth(`/api/org/campaigns/${campId}`, {
              method: "DELETE",
            });
            if (!res.ok) {
              const err = await res.json().catch(() => ({}));
              Alert.alert("Error", err.error || "Failed to delete campaign");
            }
            loadData();
          } catch {}
        },
      },
    ]);
  }

  const statusColors: Record<string, string> = {
    active: c.statusActive,
    draft: c.statusDraft,
    paused: c.statusPaused,
    completed: c.statusCompleted,
    pending_review: c.statusPending,
  };

  if (loading) {
    return (
      <View style={[styles.container, { backgroundColor: c.background }]}>
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
          <ActivityIndicator size="large" color={c.green} />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: c.background }]}>
      {firstCampaignRatingOrgId ? (
        <RatingModal
          variant="first_campaign"
          milestoneId={firstCampaignRatingOrgId}
          delayMs={2000}
          onFullyClosed={() => setFirstCampaignRatingOrgId(null)}
        />
      ) : null}
      <View style={styles.header}>
        <Text style={[styles.headerTitle, { color: c.text }]}>Campaigns</Text>
        <Pressable style={[styles.createBtn, { backgroundColor: c.green }]} onPress={openCreate}>
          <Ionicons name="add" size={18} color="#fff" />
          <Text style={styles.createBtnText}>Create</Text>
        </Pressable>
      </View>

      <View style={styles.usageAndFilters}>
        <View style={[styles.usageBar, { backgroundColor: c.cardBg }]}>
          <Text style={[styles.usageText, { color: c.textMuted }]}>
            Using <Text style={{ color: c.text, fontFamily: "SpaceGrotesk_600SemiBold" }}>{currentCount}/{maxCampaigns === 999999 ? "\u221e" : maxCampaigns}</Text> campaigns
            {" \u00b7 "}Max goal: <Text style={{ color: c.text, fontFamily: "SpaceGrotesk_600SemiBold" }}>${maxGoal >= 999999 ? "\u221e" : maxGoal.toLocaleString()}</Text>
          </Text>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator
          bounces
          style={styles.filterRowScroll}
          contentContainerStyle={[
            styles.filterRowContent,
            {
              paddingLeft: CARD_INNER_PAD,
              paddingRight: 20,
            },
          ]}
        >
        {(["all", "active", "pending_review", "draft", "paused", "completed"] as const).map((f, idx, arr) => (
          <Pressable
            key={f}
            style={[
              styles.filterChip,
              idx < arr.length - 1 && { marginRight: chipGap },
              {
                backgroundColor: filter === f ? c.green : c.cardBg,
                borderColor: filter === f ? c.green : c.border,
                paddingHorizontal: chipPadH,
              },
            ]}
            onPress={() => setFilter(f)}
          >
            <Text
              style={[
                styles.filterChipText,
                { color: filter === f ? "#fff" : c.textMuted },
                ...(Platform.OS === "android" ? [styles.filterChipTextAndroid] : []),
              ]}
            >
              {f === "pending_review" ? "Pending" : f.charAt(0).toUpperCase() + f.slice(1)}
            </Text>
          </Pressable>
        ))}
        </ScrollView>
      </View>

      <View style={[styles.shareHelpBanner, { backgroundColor: c.cardBg, borderColor: c.border }]}>
        <Ionicons name="information-circle-outline" size={18} color={c.green} style={styles.shareHelpIcon} />
        <Text style={[styles.shareHelpText, { color: c.textMuted }]}>
          Share your campaign link anywhere. Donors can give in their browser, no app or account required.
          Personal fundraisers: copy each participant&apos;s link from Fundraisers.
        </Text>
      </View>

      <ScrollView
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 90 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.green} />}
      >
        {filteredCampaigns.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: c.cardBg }]}>
            <Ionicons name="megaphone-outline" size={40} color={c.textMuted} />
            <Text style={[styles.emptyText, { color: c.textMuted }]}>No campaigns found</Text>
          </View>
        ) : (
          filteredCampaigns.map((camp) => {
            const progress = camp.goal > 0 ? Math.min((camp.raised / camp.goal) * 100, 100) : 0;
            const sColor = statusColors[camp.status] || c.textMuted;
            const imgSrc = resolveImageUrl(camp.image_url);
            return (
              <Pressable key={camp.id} style={[styles.campCard, { backgroundColor: c.cardBg }]} onPress={() => openEdit(camp)}>
                {imgSrc && (
                  <Image
                    source={{ uri: imgSrc }}
                    style={styles.campImage}
                    contentFit="cover"
                    cachePolicy="memory-disk"
                    recyclingKey={camp.id}
                    transition={200}
                    placeholder={{ blurhash: "L6PZfSi_.AyE_3t7t7R**0o#DgR4" }}
                  />
                )}
                <View style={styles.campCardTop}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.campTitle, { color: c.text }]} numberOfLines={2}>{camp.title}</Text>
                    <View style={[styles.statusBadge, { backgroundColor: sColor + "15" }]}>
                      <View style={[styles.statusDot, { backgroundColor: sColor }]} />
                      <Text style={[styles.statusText, { color: sColor }]} numberOfLines={2}>
                        {formatCampaignStatus(camp.status)}
                      </Text>
                    </View>
                  </View>
                </View>
                <View style={styles.campAmounts}>
                  <Text style={[styles.campRaised, { color: c.green }]}>${camp.raised.toLocaleString()}</Text>
                  <Text style={[styles.campGoal, { color: c.textMuted }]}> raised of ${camp.goal.toLocaleString()}</Text>
                </View>
                <View style={[styles.progressTrack, { backgroundColor: c.border }]}>
                  <View style={[styles.progressFill, { width: `${progress}%`, backgroundColor: c.green }]} />
                </View>
                <Text style={[styles.progressPercent, { color: c.textMuted }]}>{progress.toFixed(0)}% funded</Text>
                <View style={styles.campActions}>
                  {camp.status === "active" && (
                    <>
                      <Pressable
                        style={[styles.actionChip, { borderColor: c.green }]}
                        onPress={(e) => void shareCampaignLink(e, camp)}
                      >
                        <Ionicons name="share-social-outline" size={14} color={c.green} />
                        <Text style={[styles.actionChipText, { color: c.green }]}>Share</Text>
                      </Pressable>
                      <Pressable
                        style={[styles.actionChip, { borderColor: c.border }]}
                        onPress={(e) => {
                          e?.stopPropagation?.();
                          void openFundraisers(camp);
                        }}
                      >
                        <Ionicons name="people-outline" size={14} color={c.textMuted} />
                        <Text style={[styles.actionChipText, { color: c.textMuted }]}>Fundraisers</Text>
                      </Pressable>
                      <Pressable
                        style={[styles.actionChip, { borderColor: c.border }]}
                        onPress={(e) => void copyCampaignLink(e, camp)}
                      >
                        <Ionicons name="link-outline" size={14} color={c.textMuted} />
                        <Text style={[styles.actionChipText, { color: c.textMuted }]}>Copy link</Text>
                      </Pressable>
                    </>
                  )}
                  {camp.status === "active" && (
                    <Pressable style={[styles.actionChip, { borderColor: c.statusPaused }]} onPress={() => updateStatus(camp.id, "paused")}>
                      <Ionicons name="pause" size={14} color={c.statusPaused} />
                      <Text style={[styles.actionChipText, { color: c.statusPaused }]}>Pause</Text>
                    </Pressable>
                  )}
                  {camp.status === "paused" && (
                    <Pressable style={[styles.actionChip, { borderColor: c.statusActive }]} onPress={() => updateStatus(camp.id, "active")}>
                      <Ionicons name="play" size={14} color={c.statusActive} />
                      <Text style={[styles.actionChipText, { color: c.statusActive }]}>Resume</Text>
                    </Pressable>
                  )}
                  <Pressable style={[styles.actionChip, { borderColor: c.border }]} onPress={() => openEdit(camp)}>
                    <Ionicons name="create-outline" size={14} color={c.textMuted} />
                    <Text style={[styles.actionChipText, { color: c.textMuted }]}>Edit</Text>
                  </Pressable>
                  <Pressable style={[styles.actionChip, { borderColor: c.danger }]} onPress={() => deleteCampaign(camp.id)}>
                    <Ionicons name="trash-outline" size={14} color={c.danger} />
                    <Text style={[styles.actionChipText, { color: c.danger }]}>Delete</Text>
                  </Pressable>
                </View>
              </Pressable>
            );
          })
        )}
      </ScrollView>

      <Modal visible={!!fundraiserCamp} animationType="slide" presentationStyle="pageSheet">
        <View style={[{ flex: 1, backgroundColor: c.background, paddingTop: insets.top }]}>
          <View style={[styles.modalHeader, { borderBottomColor: c.border }]}>
            <Pressable onPress={() => setFundraiserCamp(null)}>
              <Text style={[styles.modalCancel, { color: c.textMuted }]}>Close</Text>
            </Pressable>
            <Text style={[styles.modalTitle, { color: c.text }]} numberOfLines={1}>
              Fundraisers
            </Text>
            <View style={{ width: 48 }} />
          </View>
          {fundraiserCamp ? (
            <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: insets.bottom + 24 }}>
              <Text style={[styles.campTitle, { color: c.text, marginBottom: 4 }]}>{fundraiserCamp.title}</Text>
              <Text style={{ color: c.textMuted, fontFamily: "SpaceGrotesk_400Regular", fontSize: 13, marginBottom: 16 }}>
                Add participants with personal share links. Donations are tracked on the leaderboard.
              </Text>

              <Text style={[styles.formLabel, { color: c.text }]}>Add fundraiser</Text>
              <TextInput
                value={newFundraiserName}
                onChangeText={setNewFundraiserName}
                placeholder="Display name"
                placeholderTextColor={c.textMuted}
                style={[styles.formInput, { color: c.text, borderColor: c.border, backgroundColor: c.cardBg }]}
              />
              <TextInput
                value={newFundraiserCode}
                onChangeText={setNewFundraiserCode}
                placeholder="Custom code (optional)"
                placeholderTextColor={c.textMuted}
                autoCapitalize="characters"
                style={[styles.formInput, { color: c.text, borderColor: c.border, backgroundColor: c.cardBg, marginTop: 8 }]}
              />
              <Pressable
                style={[styles.createBtn, { backgroundColor: c.green, alignSelf: "flex-start", marginTop: 12, marginBottom: 20 }]}
                onPress={() => void addFundraiser()}
                disabled={addingFundraiser}
              >
                <Text style={styles.createBtnText}>{addingFundraiser ? "Adding..." : "Add fundraiser"}</Text>
              </Pressable>

              <Text style={[styles.formLabel, { color: c.text }]}>Leaderboard</Text>
              {participantsLoading ? (
                <ActivityIndicator color={c.green} style={{ marginTop: 16 }} />
              ) : participants.length === 0 ? (
                <Text style={{ color: c.textMuted, fontFamily: "SpaceGrotesk_400Regular", fontSize: 14, marginTop: 8 }}>
                  No fundraisers yet.
                </Text>
              ) : (
                participants.map((p, idx) => (
                  <View
                    key={p.id}
                    style={[styles.campCard, { backgroundColor: c.cardBg, marginTop: 10, padding: 14 }]}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: c.text, fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 15 }}>
                          #{idx + 1} {p.display_name}
                        </Text>
                        <Text style={{ color: c.textMuted, fontSize: 12, fontFamily: "SpaceGrotesk_400Regular", marginTop: 2 }}>
                          ${Number(p.raised || 0).toLocaleString()} raised · {p.donor_count || 0} donors · {p.code}
                        </Text>
                      </View>
                      {p.shareUrl ? (
                        <Pressable onPress={() => void copyFundraiserLink(p.shareUrl!)}>
                          <Ionicons name="link-outline" size={20} color={c.green} />
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                ))
              )}
            </ScrollView>
          ) : null}
        </View>
      </Modal>

      <Modal visible={showForm} animationType="slide" presentationStyle="pageSheet">
        <KeyboardAvoidingView
          style={[{ flex: 1, backgroundColor: c.background }]}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <View style={[styles.modalHeader, { borderBottomColor: c.border }]}>
            <Pressable onPress={() => setShowForm(false)}>
              <Text style={[styles.modalCancel, { color: c.textMuted }]}>Cancel</Text>
            </Pressable>
            <Text style={[styles.modalTitle, { color: c.text }]}>
              {editingId ? "Edit Campaign" : "New Campaign"}
            </Text>
            <Pressable onPress={saveCampaign} disabled={saving}>
              <Text style={[styles.modalSave, { color: c.green, opacity: saving ? 0.5 : 1 }]}>
                {saving ? "Saving..." : "Save"}
              </Text>
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.formContent} keyboardShouldPersistTaps="handled">
            {[
              { key: "title", label: "Campaign Title", placeholder: "Enter campaign title", multiline: false },
              { key: "description", label: "Short Description", placeholder: "Brief description", multiline: true },
              { key: "goal", label: "Goal Amount ($)", placeholder: "5000", multiline: false, keyboard: "numeric" as const },
              { key: "location", label: "Location (optional)", placeholder: "City, State", multiline: false },
            ].map((field) => (
              <View key={field.key} style={styles.formField}>
                <Text style={[styles.formLabel, { color: c.text }]}>{field.label}</Text>
                <TextInput
                  style={[
                    styles.formInput,
                    {
                      backgroundColor: c.inputBg,
                      color: c.text,
                      minHeight: field.multiline ? 80 : 48,
                      textAlignVertical: field.multiline ? "top" : "center",
                    },
                  ]}
                  placeholder={field.placeholder}
                  placeholderTextColor={c.textLight}
                  value={(form as any)[field.key]}
                  onChangeText={(t) => setForm((f) => ({ ...f, [field.key]: t }))}
                  multiline={field.multiline}
                  keyboardType={field.keyboard || "default"}
                />
              </View>
            ))}

            <View style={[styles.sectionDivider, { borderTopColor: c.border }]} />

            <View style={styles.formField}>
              <Text style={[styles.formLabel, { color: c.text }]}>Cover Image</Text>
              <Text style={[styles.formSublabel, { color: c.textMuted }]}>
                Used as the campaign thumbnail and hero banner
              </Text>
              <View style={styles.imageModeTabs}>
                <Pressable
                  style={[
                    styles.imageModeTab,
                    {
                      backgroundColor: imageMode === "upload" ? c.green : "transparent",
                      borderColor: imageMode === "upload" ? c.green : c.border,
                    },
                  ]}
                  onPress={() => setImageMode("upload")}
                >
                  <Ionicons
                    name="cloud-upload-outline"
                    size={14}
                    color={imageMode === "upload" ? "#fff" : c.textMuted}
                  />
                  <Text
                    style={[
                      styles.imageModeTabText,
                      { color: imageMode === "upload" ? "#fff" : c.textMuted },
                    ]}
                  >
                    Upload
                  </Text>
                </Pressable>
                <Pressable
                  style={[
                    styles.imageModeTab,
                    {
                      backgroundColor: imageMode === "url" ? c.green : "transparent",
                      borderColor: imageMode === "url" ? c.green : c.border,
                    },
                  ]}
                  onPress={() => setImageMode("url")}
                >
                  <Ionicons
                    name="link-outline"
                    size={14}
                    color={imageMode === "url" ? "#fff" : c.textMuted}
                  />
                  <Text
                    style={[
                      styles.imageModeTabText,
                      { color: imageMode === "url" ? "#fff" : c.textMuted },
                    ]}
                  >
                    URL
                  </Text>
                </Pressable>
              </View>

              {imageMode === "upload" ? (
                <Pressable
                  style={[styles.uploadArea, { borderColor: c.border, backgroundColor: c.inputBg }]}
                  onPress={pickImage}
                  disabled={uploading}
                >
                  {uploading ? (
                    <View style={styles.uploadContent}>
                      <ActivityIndicator size="small" color={c.green} />
                      <Text style={[styles.uploadText, { color: c.textMuted }]}>Uploading...</Text>
                    </View>
                  ) : form.image_url ? (
                    <View style={styles.uploadContent}>
                      <Image
                        source={{ uri: resolveImageUrl(form.image_url) }}
                        style={styles.previewImage}
                        contentFit="cover"
                        cachePolicy="memory-disk"
                        transition={200}
                      />
                      <View style={styles.uploadOverlay}>
                        <View style={[styles.changeBtn, { backgroundColor: c.green }]}>
                          <Ionicons name="camera-outline" size={14} color="#fff" />
                          <Text style={styles.changeBtnText}>Change Image</Text>
                        </View>
                      </View>
                    </View>
                  ) : (
                    <View style={styles.uploadContent}>
                      <View style={[styles.uploadIconCircle, { backgroundColor: c.green + "12" }]}>
                        <Ionicons name="image-outline" size={28} color={c.green} />
                      </View>
                      <Text style={[styles.uploadTitle, { color: c.text }]}>
                        Tap to upload image
                      </Text>
                      <Text style={[styles.uploadHint, { color: c.textMuted }]}>
                        JPEG, PNG, or WebP up to 8 MB
                      </Text>
                    </View>
                  )}
                </Pressable>
              ) : (
                <View>
                  <TextInput
                    style={[styles.formInput, { backgroundColor: c.inputBg, color: c.text, minHeight: 48 }]}
                    placeholder="https://example.com/image.jpg"
                    placeholderTextColor={c.textLight}
                    value={form.image_url}
                    onChangeText={(t) => setForm((f) => ({ ...f, image_url: t }))}
                    autoCapitalize="none"
                    keyboardType="url"
                  />
                  {form.image_url.startsWith("http") && (
                    <Image
                      source={{ uri: form.image_url }}
                      style={styles.urlPreview}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                      transition={200}
                    />
                  )}
                </View>
              )}

              {form.image_url ? (
                <Pressable
                  style={styles.removeImageBtn}
                  onPress={() => setForm((f) => ({ ...f, image_url: "" }))}
                >
                  <Ionicons name="close-circle" size={16} color={c.danger} />
                  <Text style={[styles.removeImageText, { color: c.danger }]}>Remove image</Text>
                </Pressable>
              ) : null}
            </View>

            <View style={[styles.sectionDivider, { borderTopColor: c.border }]} />

            <View style={styles.formField}>
              <Text style={[styles.formLabel, { color: c.text }]}>Gallery Images</Text>
              <Text style={[styles.formSublabel, { color: c.textMuted }]}>
                Additional photos shown in the campaign detail page
              </Text>
              <>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.galleryScroll}
                >
                  {galleryImages.map((img) => (
                    <View key={img.id} style={styles.galleryItem}>
                      <Image
                        source={{ uri: resolveImageUrl(img.image_url) }}
                        style={styles.galleryThumb}
                        contentFit="cover"
                        cachePolicy="memory-disk"
                        recyclingKey={img.id}
                        transition={200}
                      />
                      <Pressable
                        style={styles.galleryRemoveBtn}
                        onPress={() => removeGalleryImage(img.id)}
                      >
                        <Ionicons name="close-circle" size={22} color={c.danger} />
                      </Pressable>
                    </View>
                  ))}
                  <Pressable
                    style={[styles.galleryAddBtn, { borderColor: c.border, backgroundColor: c.inputBg }]}
                    onPress={pickGalleryImage}
                    disabled={galleryUploading || galleryImages.length >= 5}
                  >
                    {galleryUploading ? (
                      <ActivityIndicator size="small" color={c.green} />
                    ) : (
                      <>
                        <Ionicons name="add-circle-outline" size={28} color={c.green} />
                        <Text style={[styles.galleryAddText, { color: c.textMuted }]}>Add</Text>
                      </>
                    )}
                  </Pressable>
                </ScrollView>
                {galleryImages.length === 0 && !galleryUploading && (
                  <Text style={[styles.galleryEmptyText, { color: c.textMuted }]}>
                    No gallery images yet. Tap + to add photos.
                  </Text>
                )}
                {galleryImages.length >= 5 ? (
                  <View style={[styles.galleryHint, { backgroundColor: c.green + "10", borderColor: c.green + "30" }]}>
                    <Ionicons name="information-circle-outline" size={16} color={c.green} />
                    <Text style={[styles.galleryHintText, { color: c.green }]}>Limit: 5 images</Text>
                  </View>
                ) : null}
              </>
            </View>

            <View style={[styles.sectionDivider, { borderTopColor: c.border }]} />

            {[
              { key: "story", label: "Story", placeholder: "Tell your campaign story...", multiline: true, tall: true },
              { key: "about", label: "About", placeholder: "About this campaign...", multiline: true },
            ].map((field) => (
              <View key={field.key} style={styles.formField}>
                <Text style={[styles.formLabel, { color: c.text }]}>{field.label}</Text>
                <TextInput
                  style={[
                    styles.formInput,
                    {
                      backgroundColor: c.inputBg,
                      color: c.text,
                      minHeight: field.tall ? 120 : 80,
                      textAlignVertical: "top",
                    },
                  ]}
                  placeholder={field.placeholder}
                  placeholderTextColor={c.textLight}
                  value={(form as any)[field.key]}
                  onChangeText={(t) => setForm((f) => ({ ...f, [field.key]: t }))}
                  multiline
                />
              </View>
            ))}
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: SCREEN_H_PAD,
    paddingTop: 12,
    paddingBottom: 10,
  },
  headerTitle: { fontFamily: "SpaceGrotesk_700Bold", fontSize: 26 },
  createBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 14,
  },
  createBtnText: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 14, color: "#fff" },
  /** Shared horizontal inset with header + list so usage, filters, and cards share one column. */
  usageAndFilters: {
    marginHorizontal: SCREEN_H_PAD,
    marginBottom: 10,
  },
  usageBar: {
    paddingVertical: 10,
    paddingHorizontal: CARD_INNER_PAD,
    borderRadius: 12,
    marginBottom: 10,
  },
  usageText: { fontFamily: "SpaceGrotesk_400Regular", fontSize: 13 },
  shareHelpBanner: {
    marginHorizontal: SCREEN_H_PAD,
    marginBottom: 10,
    paddingVertical: 10,
    paddingHorizontal: CARD_INNER_PAD,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "flex-start",
  },
  shareHelpIcon: { marginTop: 1, marginRight: 8 },
  shareHelpText: {
    flex: 1,
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 13,
    lineHeight: 18,
  },
  filterRowScroll: {
    alignSelf: "stretch",
  },
  filterRowContent: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 4,
  },
  filterChip: {
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  filterChipText: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 13,
    lineHeight: 16,
    textAlign: "center",
  },
  filterChipTextAndroid: {
    includeFontPadding: false,
  },
  list: { paddingHorizontal: SCREEN_H_PAD },
  emptyCard: {
    borderRadius: 16,
    padding: 40,
    alignItems: "center",
  },
  emptyText: { fontFamily: "SpaceGrotesk_500Medium", fontSize: 15, marginTop: 12 },
  campCard: {
    borderRadius: 18,
    padding: 18,
    marginBottom: 12,
    overflow: "hidden",
  },
  campImage: {
    width: "100%",
    height: 160,
    borderRadius: 12,
    marginBottom: 14,
  },
  campCardTop: {
    flexDirection: "row",
    marginBottom: 12,
  },
  campTitle: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 16, marginBottom: 6 },
  statusBadge: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 8,
  },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { fontFamily: "SpaceGrotesk_500Medium", fontSize: 11, textTransform: "capitalize" },
  campAmounts: { flexDirection: "row", alignItems: "baseline", marginBottom: 8 },
  campRaised: { fontFamily: "SpaceGrotesk_700Bold", fontSize: 20 },
  campGoal: { fontFamily: "SpaceGrotesk_400Regular", fontSize: 13 },
  progressTrack: { height: 6, borderRadius: 3, overflow: "hidden" },
  progressFill: { height: "100%", borderRadius: 3 },
  progressPercent: { fontFamily: "SpaceGrotesk_400Regular", fontSize: 12, marginTop: 6 },
  campActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(0,0,0,0.06)",
    paddingTop: 14,
  },
  actionChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
  },
  actionChipText: { fontFamily: "SpaceGrotesk_500Medium", fontSize: 12 },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalCancel: { fontFamily: "SpaceGrotesk_500Medium", fontSize: 15 },
  modalTitle: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 17 },
  modalSave: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 15 },
  formContent: { padding: 20, paddingBottom: 40 },
  formField: { marginBottom: 20 },
  formLabel: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 15, marginBottom: 2 },
  formSublabel: { fontFamily: "SpaceGrotesk_400Regular", fontSize: 12, marginBottom: 10 },
  sectionDivider: { borderTopWidth: 1, marginBottom: 20, marginTop: 4 },
  formInput: {
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 12,
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 15,
  },
  imageModeTabs: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 12,
  },
  imageModeTab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  imageModeTabText: { fontFamily: "SpaceGrotesk_500Medium", fontSize: 13 },
  uploadArea: {
    borderRadius: 14,
    borderWidth: 1.5,
    borderStyle: "dashed",
    overflow: "hidden",
  },
  uploadContent: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 28,
    position: "relative",
  },
  uploadIconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  uploadTitle: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 15,
    marginBottom: 4,
  },
  uploadHint: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 12,
  },
  uploadText: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 14,
    marginTop: 8,
  },
  previewImage: {
    width: "100%",
    height: 180,
    borderRadius: 12,
  },
  uploadOverlay: {
    position: "absolute",
    bottom: 36,
    alignItems: "center",
  },
  changeBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
  },
  changeBtnText: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 12,
    color: "#fff",
  },
  urlPreview: {
    width: "100%",
    height: 160,
    borderRadius: 12,
    marginTop: 10,
  },
  removeImageBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 8,
    alignSelf: "flex-start",
  },
  removeImageText: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 12,
  },
  galleryHint: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
  },
  galleryHintText: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 13,
    flex: 1,
  },
  galleryScroll: {
    gap: 10,
    paddingVertical: 4,
  },
  galleryItem: {
    position: "relative",
  },
  galleryThumb: {
    width: 100,
    height: 100,
    borderRadius: 12,
  },
  galleryRemoveBtn: {
    position: "absolute",
    top: -6,
    right: -6,
    backgroundColor: "#fff",
    borderRadius: 11,
  },
  galleryAddBtn: {
    width: 100,
    height: 100,
    borderRadius: 12,
    borderWidth: 1.5,
    borderStyle: "dashed",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  galleryAddText: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 12,
  },
  galleryEmptyText: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 13,
    textAlign: "center",
    marginTop: 8,
  },
});
