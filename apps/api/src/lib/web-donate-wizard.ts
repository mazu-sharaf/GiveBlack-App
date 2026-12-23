import { env } from "../config/env.js";
import { getStoreUrl } from "./mobile-app-version.js";

export type WebGalleryItem = { image_url: string; caption?: string | null };
export type WebCampaignForDonate = {
  id: string;
  orgId: string;
  title: string;
  description: string;
  story: string | null;
  about: string | null;
  mainImageUrl: string | null;
  location: string | null;
  goal: number;
  raised: number;
  donorCount: number;
  orgName: string;
  orgImageUrl: string | null;
  orgVerified: boolean;
  orgDescription: string | null;
  categoryName: string | null;
  status: string;
  gallery: WebGalleryItem[];
};

export type WebDonateWizardOpts = {
  baseUrl: string;
  campaign: WebCampaignForDonate;
  sellerCode?: string;
  fundraiserBanner?: string | null;
  showCancelled?: boolean;
  supportEmail?: string;
  appleUrl?: string;
  playUrl?: string;
};

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function stripHtml(s: string): string {
  return s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function resolveImg(base: string, url: string | null | undefined, fallback: string): string {
  if (!url || !String(url).trim()) return fallback;
  let u = String(url).trim();
  if (u.startsWith("http://") || u.startsWith("https://")) return u;
  if (u.startsWith("/app/uploads/")) {
    u = `/uploads/${u.slice("/app/uploads/".length)}`;
  } else if (u.startsWith("uploads/")) {
    u = `/${u}`;
  } else if (!u.startsWith("/")) {
    u = `/${u}`;
  }
  const b = base.replace(/\/$/, "").replace(/\/app$/i, "");
  return `${b}${u}`;
}

function formatParagraphs(text: string): string {
  const plain = stripHtml(text);
  if (!plain) return "";
  return plain
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p class="story-p">${escHtml(p)}</p>`)
    .join("");
}

export function webDonateStepNavMarkup(opts: { activeStep: number }): string {
  const active = opts.activeStep;
  const items = [
    { n: 1, label: "Campaign" },
    { n: 2, label: "Account" },
    { n: 3, label: "Pay" },
    { n: 4, label: "Thank you" },
  ];
  return items
    .map((item) => {
      const cls =
        item.n === active ? "active" : item.n < active ? "done" : "upcoming";
      return `<div class="wizard-step-item ${cls}" data-step="${item.n}" role="listitem" aria-current="${item.n === active ? "step" : "false"}"><span class="step-num">${item.n}</span><span class="step-label">${escHtml(item.label)}</span></div>`;
    })
    .join("");
}

export function webWizardStepStyles(): string {
  return `
.sticky-top-stack{position:sticky;top:0;z-index:50;background:rgba(9,9,11,0.92);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border-bottom:1px solid rgba(255,255,255,0.08);}
.sticky-top-stack .sticky-header{position:relative;top:auto;z-index:auto;padding-bottom:10px;}
.wizard-step-nav{display:flex;gap:6px;padding:0 12px 12px;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none;}
.wizard-step-nav::-webkit-scrollbar{display:none;}
.wizard-step-item{flex:1;min-width:62px;display:flex;flex-direction:column;align-items:center;gap:4px;padding:8px 4px;border-radius:12px;border:1px solid transparent;transition:background 0.2s,border-color 0.2s;}
.step-num{width:22px;height:22px;border-radius:999px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;background:rgba(255,255,255,0.08);color:rgba(161,161,170,0.95);}
.step-label{font-size:10px;font-weight:600;text-align:center;line-height:1.2;color:rgba(161,161,170,0.95);white-space:nowrap;}
.wizard-step-item.active{border-color:rgba(28,191,114,0.45);background:rgba(28,191,114,0.1);}
.wizard-step-item.active .step-num{background:#1cbf72;color:#fff;}
.wizard-step-item.active .step-label{color:#86efac;}
.wizard-step-item.done .step-num{background:rgba(28,191,114,0.25);color:#86efac;}
.wizard-step-item.done .step-label{color:rgba(134,239,172,0.85);}
.wizard-step-item.upcoming{opacity:0.72;}
.wizard-current-label{padding:0 16px 10px;font-size:12px;color:rgba(161,161,170,0.95);}
.wizard-current-label strong{color:#fafafa;font-weight:600;}
.wizard-progress{display:none;}
.btn-green-arrow{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding:18px 20px;background:#1cbf72;color:#fff;border:none;border-radius:16px;font-size:16px;font-weight:700;cursor:pointer;font-family:inherit;margin-bottom:12px;text-align:left;transition:background 0.2s,transform 0.15s;}
.btn-green-arrow:hover{background:#17a864;}
.btn-green-arrow:active{transform:scale(0.99);}
.btn-green-arrow:disabled{background:rgba(113,113,122,0.6);cursor:not-allowed;}
.btn-green-arrow svg{flex-shrink:0;opacity:0.95;}
.btn-green-arrow-sub{display:block;font-size:12px;font-weight:500;opacity:0.92;margin-top:4px;line-height:1.35;}
.btn-back-inline{padding:14px 18px;border-radius:16px;border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.04);color:#fafafa;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;}
.btn-back-inline:hover{background:rgba(255,255,255,0.08);}
.auth-option-label{font-size:13px;font-weight:600;color:rgba(212,212,216,0.95);margin:0 0 10px;}
.auth-option-block{margin-bottom:18px;}
.step-actions{display:flex;gap:10px;margin-top:20px;}
.step-actions .btn-back-inline{flex:0 0 auto;}
.step-actions .btn-primary,.step-actions .btn-green-arrow{flex:1;margin-bottom:0;}
.auth-divider{display:flex;align-items:center;gap:12px;margin:20px 0 16px;color:rgba(161,161,170,0.95);font-size:12px;font-weight:600;}
.auth-divider::before,.auth-divider::after{content:"";flex:1;height:1px;background:rgba(255,255,255,0.1);}
.google-wrap{display:flex;justify-content:center;margin:4px 0 8px;min-height:44px;}
.auth-switch{margin-top:14px;font-size:13px;color:rgba(161,161,170,0.95);text-align:center;}
.auth-switch button{border:0;background:none;color:#a78bfa;font-weight:600;cursor:pointer;font-family:inherit;font-size:13px;padding:0;}
.auth-switch button:hover{text-decoration:underline;}
.wizard-step{display:none;}
#btnDonateStart{position:sticky;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:20;box-shadow:0 10px 30px rgba(0,0,0,0.55);}
.wizard-step.active{display:block;}
.section-title{font-size:16px;font-weight:700;margin:18px 0 10px;color:#fafafa;}
.story-p{font-size:14px;color:rgba(212,212,216,0.92);line-height:1.6;margin-bottom:10px;}
.stats-row{display:flex;gap:16px;flex-wrap:wrap;margin:12px 0;}
.stat-item{flex:1;min-width:90px;}
.stat-val{font-size:18px;font-weight:700;color:#1cbf72;}
.stat-label{font-size:11px;color:rgba(161,161,170,0.95);margin-top:2px;}
.meta-tags{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0;}
.meta-tag{font-size:11px;padding:6px 10px;border-radius:999px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);color:rgba(212,212,216,0.9);}
.gallery-scroll{display:flex;gap:10px;overflow-x:auto;padding-bottom:8px;-webkit-overflow-scrolling:touch;scroll-snap-type:x mandatory;}
.gallery-item{flex:0 0 72%;max-width:280px;scroll-snap-align:start;border-radius:16px;overflow:hidden;border:1px solid rgba(255,255,255,0.08);aspect-ratio:4/3;background:#18181b;}
.gallery-item img{width:100%;height:100%;object-fit:cover;display:block;}
.org-block{display:flex;align-items:center;gap:12px;margin-top:14px;padding-top:14px;border-top:1px solid rgba(255,255,255,0.08);}
.org-avatar{width:44px;height:44px;border-radius:12px;background:rgba(28,191,114,0.15);display:flex;align-items:center;justify-content:center;font-weight:700;color:#86efac;font-size:16px;overflow:hidden;flex-shrink:0;}
.org-avatar img{width:100%;height:100%;object-fit:cover;}
.org-name{font-size:14px;font-weight:600;}
.org-verified{font-size:11px;color:#1cbf72;margin-top:2px;}
.choose-grid{display:grid;gap:12px;margin-top:8px;}
.choose-card{text-align:left;padding:18px;border-radius:20px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.04);cursor:pointer;font-family:inherit;color:inherit;transition:border-color 0.2s,background 0.2s;}
.choose-card:hover{border-color:rgba(167,139,250,0.5);background:rgba(139,92,246,0.08);}
.choose-card h3{font-size:16px;font-weight:700;margin-bottom:6px;}
.choose-card p{font-size:13px;color:rgba(161,161,170,0.95);line-height:1.45;}
.benefits-list{margin:14px 0 0;padding:0;list-style:none;}
.benefits-list li{font-size:13px;color:rgba(212,212,216,0.9);padding:8px 0 8px 24px;position:relative;line-height:1.4;border-bottom:1px solid rgba(255,255,255,0.05);}
.benefits-list li:last-child{border-bottom:none;}
.benefits-list li::before{content:"✓";position:absolute;left:0;color:#1cbf72;font-weight:700;}
.signin-card{text-align:center;padding:28px 20px;}
.signin-card h2{font-size:20px;font-weight:700;margin-bottom:8px;}
.google-wrap{display:flex;justify-content:center;margin:20px 0;min-height:44px;}
.signed-in-badge{display:inline-flex;align-items:center;gap:8px;padding:10px 14px;border-radius:14px;background:rgba(28,191,114,0.12);border:1px solid rgba(28,191,114,0.35);color:#86efac;font-size:13px;margin-bottom:12px;}
.summary-box{background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:16px;margin-bottom:16px;}
.summary-row{display:flex;justify-content:space-between;padding:8px 0;font-size:13px;border-bottom:1px solid rgba(255,255,255,0.06);}
.summary-row:last-child{border-bottom:none;}
.summary-row span:first-child{color:rgba(161,161,170,0.95);}
.summary-row span:last-child{font-weight:600;text-align:right;max-width:58%;}
.summary-total{font-size:22px;font-weight:800;color:#1cbf72;text-align:center;margin:12px 0 4px;}
.header-row{display:flex;align-items:center;justify-content:space-between;gap:12px;}
.header-back{border:0;background:transparent;color:#a78bfa;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;padding:4px 0;display:none;}
.header-back.visible{display:block;}
.completed-banner{background:rgba(113,113,122,0.2);border:1px solid rgba(255,255,255,0.1);color:rgba(212,212,216,0.9);border-radius:14px;padding:12px 14px;font-size:13px;margin-bottom:14px;}
.auth-card{padding:18px 16px;}
.auth-card .field{margin-bottom:10px;gap:6px;}
.auth-tabs{display:flex;gap:4px;padding:4px;border-radius:12px;background:rgba(255,255,255,0.06);margin-bottom:14px;}
.auth-tab{flex:1;padding:9px 8px;border:1px solid transparent;border-radius:10px;background:transparent;color:rgba(161,161,170,0.95);font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;transition:background 0.2s,color 0.2s,border-color 0.2s;}
.auth-tab:hover{color:#86efac;background:rgba(28,191,114,0.1);border-color:rgba(28,191,114,0.25);}
.auth-tab.active{background:rgba(28,191,114,0.16);color:#86efac;border-color:rgba(28,191,114,0.45);box-shadow:0 0 0 1px rgba(28,191,114,0.12);}
.auth-panel{display:none;}
.auth-panel.active{display:block;}
.auth-card-title{font-size:20px;font-weight:700;margin:0 0 4px;color:#fafafa;}
.auth-card-sub{font-size:13px;color:rgba(161,161,170,0.95);margin:0 0 14px;line-height:1.4;}
.auth-form{display:grid;gap:10px;}
.input-icon-wrap{position:relative;}
.input-icon-wrap.glass-input-wrap{overflow:visible;}
.password-input-row{display:flex;align-items:center;gap:0;width:100%;}
.password-input-row .input-icon{position:static;transform:none;flex-shrink:0;margin-left:14px;}
.password-input-row .glass-input{flex:1;min-width:0;padding-left:10px;padding-right:8px;}
.password-input-row .glass-input.with-icon{padding-left:10px;}
.password-input-row .glass-input.with-icon-right{padding-right:8px;}
.input-icon{position:absolute;left:14px;top:50%;transform:translateY(-50%);width:16px;height:16px;color:rgba(113,113,122,0.95);pointer-events:none;display:flex;}
.input-icon svg{width:16px;height:16px;}
.glass-input.with-icon{padding-left:42px;}
.glass-input.with-icon-right{padding-right:48px;}
.pw-toggle{flex-shrink:0;display:flex;align-items:center;justify-content:center;width:40px;height:40px;margin-right:4px;border:0;background:transparent;color:#d4d4d8;cursor:pointer;border-radius:10px;transition:color 0.2s,background 0.2s;}
.pw-toggle svg{width:18px;height:18px;}
.pw-toggle:hover{color:#fafafa;background:rgba(255,255,255,0.08);}
.pw-toggle:focus-visible{outline:2px solid rgba(28,191,114,0.55);outline-offset:2px;}
.btn-continue{width:100%;padding:13px 16px;border-radius:12px;background:#fafafa;color:#18181b;border:none;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit;margin-top:2px;transition:background 0.2s;}
.btn-continue:hover{background:#e4e4e7;}
.btn-continue:disabled{opacity:0.6;cursor:not-allowed;}
.auth-or{display:flex;align-items:center;gap:10px;margin:14px 0 12px;color:rgba(113,113,122,0.95);font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;}
.auth-or::before,.auth-or::after{content:"";flex:1;height:1px;background:rgba(255,255,255,0.1);}
.btn-oauth{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.12);background:rgba(9,9,11,0.85);color:#fafafa;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;transition:background 0.2s,border-color 0.2s;}
.btn-oauth:hover{background:rgba(39,39,42,0.95);border-color:rgba(255,255,255,0.18);}
.btn-oauth svg{width:18px;height:18px;flex-shrink:0;}
.auth-switch{margin-top:12px;margin-bottom:0;}
.auth-stack{display:grid;gap:10px;margin-top:14px;}
.fee-card{background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:16px;margin:16px 0;}
.fee-section-title{font-size:16px;font-weight:700;color:#fafafa;margin:0 0 8px;}
.fee-guide{font-size:13px;color:rgba(161,161,170,0.95);line-height:1.45;margin:0 0 12px;}
.org-code-input{margin-top:4px;}
.partner-banner{display:none;margin-top:12px;padding:12px 14px;border-radius:12px;background:rgba(28,191,114,0.1);border:1px solid rgba(28,191,114,0.35);color:#86efac;font-size:13px;line-height:1.4;}
.partner-banner.error{background:rgba(239,68,68,0.1);border-color:rgba(239,68,68,0.35);color:#fca5a5;}
.fee-row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 0;font-size:14px;}
.fee-row-label{color:rgba(161,161,170,0.95);flex:1;}
.fee-row-value{font-weight:600;color:#fafafa;text-align:right;white-space:nowrap;}
.fee-divider{height:1px;background:rgba(255,255,255,0.08);margin:2px 0;}
.fee-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0 8px;}
.fee-toggle-copy{flex:1;min-width:0;}
.fee-toggle-title{font-size:14px;font-weight:600;color:#fafafa;}
.fee-percent{font-size:13px;font-weight:700;color:#1cbf72;margin-top:4px;}
.toggle-switch{position:relative;width:48px;height:28px;flex-shrink:0;}
.toggle-switch input{opacity:0;width:0;height:0;position:absolute;}
.toggle-slider{position:absolute;cursor:pointer;inset:0;background:rgba(63,63,70,0.95);border-radius:999px;transition:background 0.2s;}
.toggle-slider:before{position:absolute;content:"";height:22px;width:22px;left:3px;bottom:3px;background:#fff;border-radius:50%;transition:transform 0.2s;}
.toggle-switch input:checked + .toggle-slider{background:#1cbf72;}
.toggle-switch input:checked + .toggle-slider:before{transform:translateX(20px);}
.slider-row{display:flex;align-items:center;gap:8px;padding:4px 0 12px;}
.slider-label{font-size:11px;color:rgba(161,161,170,0.95);flex-shrink:0;width:24px;}
.slider-label.right{text-align:right;}
.dot-slider{display:flex;align-items:center;justify-content:space-between;flex:1;min-width:0;padding:0 2px;}
.dot-slider-btn{border:0;padding:0;cursor:pointer;background:rgba(63,63,70,0.95);border-radius:999px;transition:background 0.15s,width 0.15s,height 0.15s;}
.dot-slider-btn.active{background:#1cbf72;}
.dot-slider-btn.size-sm{width:10px;height:10px;}
.dot-slider-btn.size-lg{width:16px;height:16px;}
.fee-org-row .fee-row-label,.fee-org-row .fee-row-value{color:#1cbf72;font-weight:600;}
.fee-total-row .fee-row-label,.fee-total-row .fee-row-value{font-size:16px;font-weight:800;color:#fafafa;}
`;
}

export function webDonateWizardPage(opts: WebDonateWizardOpts, darkStyles: string): string {
  const c = opts.campaign;
  const baseTrimmed = opts.baseUrl.replace(/\/$/, "").replace(/\/app$/i, "");
  const defaultOg = `${baseTrimmed}/app/assets/og-image.png`;
  const logoUrl = escHtml(`${baseTrimmed}/app/assets/giveblack-wordmark-dark.png`);
  const heroImageRaw = resolveImg(baseTrimmed, c.mainImageUrl, defaultOg);
  const heroImage = escHtml(heroImageRaw);
  const orgAvatar = c.orgImageUrl ? `<img src="${escHtml(resolveImg(baseTrimmed, c.orgImageUrl, defaultOg))}" alt=""/>` : escHtml((c.orgName || "G").slice(0, 1).toUpperCase());

  const title = escHtml(c.title);
  const orgName = escHtml(c.orgName);
  const campaignId = escHtml(c.id);
  const orgId = escHtml(c.orgId);
  const sellerCode = opts.sellerCode ? escHtml(opts.sellerCode) : "";
  const fundraiserBanner = opts.fundraiserBanner ? escHtml(opts.fundraiserBanner) : "";
  const supportEmail = escHtml(opts.supportEmail || env.SUPPORT_EMAIL || "support@giveblackapp.com");
  const appleUrl = escHtml(opts.appleUrl || getStoreUrl("ios"));
  const playUrl = escHtml(opts.playUrl || getStoreUrl("android"));

  const goal = Number(c.goal ?? 0) || 0;
  const raised = Number(c.raised ?? 0) || 0;
  const donorCount = Number(c.donorCount ?? 0) || 0;
  const progressPct = goal > 0 ? Math.min(100, Math.round((raised / goal) * 100)) : 0;
  const raisedStr = raised.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const goalStr = goal.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

  const storyHtml = formatParagraphs(c.story || c.description || "");
  const aboutHtml = formatParagraphs(c.about || c.orgDescription || "");

  const galleryHtml =
    c.gallery.length > 0
      ? `<div class="gallery-section"><h3 class="section-title">Gallery</h3><div class="gallery-scroll">${c.gallery
          .map((g) => {
            const src = escHtml(resolveImg(baseTrimmed, g.image_url, defaultOg));
            const cap = g.caption ? escHtml(g.caption) : "";
            return `<div class="gallery-item"><img src="${src}" alt="${cap}" loading="lazy"/></div>`;
          })
          .join("")}</div></div>`
      : "";

  const metaTags = [
    c.categoryName ? `<span class="meta-tag">${escHtml(c.categoryName)}</span>` : "",
    c.location ? `<span class="meta-tag">${escHtml(c.location)}</span>` : "",
    c.status === "completed" ? `<span class="meta-tag">Completed</span>` : "",
  ]
    .filter(Boolean)
    .join("");

  const progressBlock =
    goal > 0
      ? `<div class="progress-wrap"><div class="progress-meta"><span>${raisedStr} raised</span><span>${progressPct}% of ${goalStr}</span></div><div class="progress-track"><div class="progress-fill" style="width:${progressPct}%"></div></div></div>`
      : raised > 0
        ? `<p class="raised-only">${raisedStr} raised so far</p>`
        : "";

  const apiCheckout = `${baseTrimmed}/api/payments/public-donate-checkout`;
  const apiDonationSession = `${baseTrimmed}/api/payments/donation-session`;
  const apiGoogleAuth = `${baseTrimmed}/api/auth/oauth/google`;
  const googleClientId = (process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || "").trim();
  const sellerJs = JSON.stringify(opts.sellerCode || "");
  const hasGoogle = Boolean(googleClientId);
  const arrowSvg = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M13 6l6 6-6 6"/></svg>`;
  const iconMail = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>`;
  const iconLock = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
  const iconUser = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
  const iconEye = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`;
  const iconEyeOff = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>`;
  const iconGoogle = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>`;
  const iconSkip = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/><line x1="18" x2="6" y1="6" y2="18"/></svg>`;
  const apiLogin = `${baseTrimmed}/api/auth/login`;
  const apiSignup = `${baseTrimmed}/api/auth/signup/donor`;
  const googleRedirectUri = `${baseTrimmed}/app/auth/google/web/callback`;
  const apiFundLookupBase = `${baseTrimmed}/api/fund-codes/lookup?code=`;

  const plainDesc = stripHtml(c.description || `Support ${c.orgName} on Give Black.`).slice(0, 300);
  const ogTitle = escHtml(`Support ${c.title} on Give Black`);
  const ogDesc = escHtml(plainDesc);
  const ogImage = escHtml(heroImageRaw);
  const canonicalUrl = escHtml(`${baseTrimmed}/c/${encodeURIComponent(c.id)}`);

  return `<!DOCTYPE html>
<html lang="en" class="dark"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"/>
<meta name="theme-color" content="#09090b"/>
<title>${title} | GiveBlack</title>
<meta name="description" content="${ogDesc}"/>
<link rel="canonical" href="${canonicalUrl}"/>
<meta property="og:title" content="${ogTitle}"/>
<meta property="og:description" content="${ogDesc}"/>
<meta property="og:type" content="website"/>
<meta property="og:url" content="${canonicalUrl}"/>
<meta property="og:image" content="${ogImage}"/>
<meta property="og:image:secure_url" content="${ogImage}"/>
<meta property="og:image:alt" content="${ogTitle}"/>
<meta property="og:site_name" content="Give Black"/>
<meta name="twitter:card" content="summary_large_image"/>
<meta name="twitter:title" content="${ogTitle}"/>
<meta name="twitter:description" content="${ogDesc}"/>
<meta name="twitter:image" content="${ogImage}"/>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap" rel="stylesheet"/>
<style>${darkStyles}${webWizardStepStyles()}</style>
</head><body>
<div class="sticky-top-stack">
<header class="sticky-header header-row">
  <a href="https://giveblackapp.com/" class="logo-link" aria-label="GiveBlack home">
    <img src="${logoUrl}" alt="GiveBlack" class="wordmark" width="140" height="32"/>
  </a>
  <button type="button" class="header-back" id="headerBack" aria-label="Go back">Back</button>
</header>
<nav class="wizard-step-nav" id="wizardStepNav" role="list" aria-label="Donation steps">
  ${webDonateStepNavMarkup({ activeStep: 1 })}
</nav>
<p class="wizard-current-label" id="wizardCurrentLabel">Step <strong>1</strong> of 4: <strong>Campaign</strong></p>
</div>

<main class="page">
  ${opts.showCancelled ? `<div class="cancel-banner" role="status">Payment cancelled. You can safely try again.<button type="button" class="cancel-dismiss" onclick="this.parentElement.remove()" aria-label="Dismiss">×</button></div>` : ""}
  ${fundraiserBanner ? `<div class="fundraiser-banner">${fundraiserBanner}</div>` : ""}
  ${c.status === "completed" ? `<div class="completed-banner">This campaign has ended. You can still review details below.</div>` : ""}

  <!-- Step 1: Campaign details -->
  <section class="wizard-step active" id="step-details" data-step="1">
    <section class="glass-card hero-card">
      <div class="hero-image-wrap"><img src="${heroImage}" alt="${title}" class="hero-image" loading="eager"/></div>
      <div class="hero-body">
        <h1>${title}</h1>
        ${metaTags ? `<div class="meta-tags">${metaTags}</div>` : ""}
        ${progressBlock}
        <div class="stats-row">
          <div class="stat-item"><div class="stat-val">${donorCount.toLocaleString()}</div><div class="stat-label">Donors</div></div>
          <div class="stat-item"><div class="stat-val">${raisedStr}</div><div class="stat-label">Raised</div></div>
          ${goal > 0 ? `<div class="stat-item"><div class="stat-val">${goalStr}</div><div class="stat-label">Goal</div></div>` : ""}
        </div>
        <div class="org-block">
          <div class="org-avatar">${orgAvatar}</div>
          <div>
            <div class="org-name">${orgName}</div>
            ${c.orgVerified ? `<div class="org-verified">Verified organization</div>` : ""}
          </div>
        </div>
      </div>
    </section>
    ${storyHtml ? `<section class="glass-card"><h3 class="section-title">Story</h3>${storyHtml}</section>` : ""}
    ${galleryHtml}
    ${aboutHtml ? `<section class="glass-card"><h3 class="section-title">About the organization</h3>${aboutHtml}</section>` : ""}
    <button type="button" class="btn-green-arrow" id="btnDonateStart" ${c.status !== "active" ? "disabled" : ""}>
      <span>${c.status === "active" ? "Donate" : "Donations closed"}<span class="btn-green-arrow-sub">Continue to checkout</span></span>
      ${arrowSvg}
    </button>
  </section>

  <!-- Step 2: Account (sign in / create account) -->
  <section class="wizard-step" id="step-account" data-step="2">
    <section class="glass-card auth-card form-card">
      <div id="signedInBadgeAuth" class="signed-in-badge" style="display:none"></div>
      <div id="authBlock">
        <div class="auth-tabs" role="tablist" aria-label="Account type">
          <button type="button" class="auth-tab active" data-tab="signup" role="tab" aria-selected="true">Create account</button>
          <button type="button" class="auth-tab" data-tab="login" role="tab" aria-selected="false">Sign in</button>
        </div>

        <div class="auth-panel" data-tab="login" role="tabpanel">
          <h2 class="auth-card-title">Welcome back</h2>
          <p class="auth-card-sub">Sign in to your GiveBlack donor account. Same login as the mobile app.</p>
          <form id="loginForm" class="auth-form">
            <div class="field">
              <label class="label" for="loginEmail">Email</label>
              <div class="input-icon-wrap glass-input-wrap">
                <span class="input-icon">${iconMail}</span>
                <input class="glass-input with-icon" id="loginEmail" name="email" type="email" placeholder="you@example.com" autocomplete="email" required/>
              </div>
            </div>
            <div class="field">
              <label class="label" for="loginPassword">Password</label>
              <div class="input-icon-wrap glass-input-wrap">
                <div class="password-input-row">
                  <span class="input-icon">${iconLock}</span>
                  <input class="glass-input with-icon with-icon-right" id="loginPassword" name="password" type="password" placeholder="Your password" autocomplete="current-password" required/>
                  <button type="button" class="pw-toggle" id="loginPwToggle" aria-label="Show password" title="Show password">${iconEye}</button>
                </div>
              </div>
            </div>
            <button type="submit" class="btn-continue">Continue</button>
          </form>
          ${hasGoogle ? `<div class="auth-or"><span>or</span></div>
          <button type="button" class="btn-oauth" id="btnGoogleLogin">${iconGoogle}<span>Continue with Google</span></button>` : ""}
          <div class="err" id="errLogin"></div>
          <p class="auth-switch">Don&apos;t have an account? <button type="button" id="switchToSignup">Create one</button></p>
        </div>

        <div class="auth-panel active" data-tab="signup" role="tabpanel">
          <h2 class="auth-card-title">Create an account</h2>
          <p class="auth-card-sub">Track donations, save favorites, and see your impact over time.</p>
          <form id="signupForm" class="auth-form">
            <div class="field">
              <label class="label" for="signupName">Full name</label>
              <div class="input-icon-wrap glass-input-wrap">
                <span class="input-icon">${iconUser}</span>
                <input class="glass-input with-icon" id="signupName" name="name" type="text" placeholder="Your name" autocomplete="name" required/>
              </div>
            </div>
            <div class="field">
              <label class="label" for="signupEmail">Email</label>
              <div class="input-icon-wrap glass-input-wrap">
                <span class="input-icon">${iconMail}</span>
                <input class="glass-input with-icon" id="signupEmail" name="email" type="email" placeholder="you@example.com" autocomplete="email" required/>
              </div>
            </div>
            <div class="field">
              <label class="label" for="signupPassword">Password</label>
              <div class="input-icon-wrap glass-input-wrap">
                <div class="password-input-row">
                  <span class="input-icon">${iconLock}</span>
                  <input class="glass-input with-icon with-icon-right" id="signupPassword" name="password" type="password" placeholder="At least 6 characters" autocomplete="new-password" required/>
                  <button type="button" class="pw-toggle" id="signupPwToggle" aria-label="Show password" title="Show password">${iconEye}</button>
                </div>
              </div>
            </div>
            <button type="submit" class="btn-continue">Sign up</button>
          </form>
          ${hasGoogle ? `<div class="auth-or"><span>or</span></div>
          <button type="button" class="btn-oauth" id="btnGoogleSignup">${iconGoogle}<span>Continue with Google</span></button>` : ""}
          <div class="err" id="errSignup"></div>
          <p class="auth-switch">Already have an account? <button type="button" id="switchToSignin">Sign in</button></p>
        </div>

        <div class="auth-stack">
          <button type="button" class="btn-oauth" id="btnSkipAnonymous">${iconSkip}<span>Skip this, make payment anonymously</span></button>
        </div>
      </div>
      <div class="step-actions"><button type="button" class="btn-back-inline" data-goto="1">Previous</button></div>
    </section>
  </section>

  <!-- Step 3: Amount & pay -->
  <section class="wizard-step" id="step-pay" data-step="3">
    <section class="glass-card form-card">
      <h2 class="form-heading">Choose amount</h2>
      <p class="form-sub">Review your gift, then continue to secure Stripe checkout.</p>
      <div class="field">
        <label class="label">Donation amount (USD)</label>
        <div class="amount-chips" id="amountChips">
          <button type="button" class="chip active" data-amount="25">$25</button>
          <button type="button" class="chip" data-amount="50">$50</button>
          <button type="button" class="chip" data-amount="100">$100</button>
          <button type="button" class="chip" data-amount="custom">Custom</button>
        </div>
        <div class="glass-input-wrap" style="margin-top:10px;">
          <input class="glass-input" id="amountInput" type="number" min="1" step="1" value="25" inputmode="decimal"/>
        </div>
      </div>

      <div class="fee-card">
        <h3 class="fee-section-title">Organizational Code</h3>
        <p class="fee-guide">Optional: use a code to route education and endowment contributions to an approved organization.</p>
        <div class="glass-input-wrap org-code-input">
          <input class="glass-input" id="orgCodeInput" type="text" placeholder="Enter code (e.g. HARLEM2026)" autocomplete="off" autocapitalize="characters"/>
        </div>
        <div class="partner-banner" id="partnerBanner"></div>
      </div>

      <div class="fee-card" id="feeBreakdownCard">
        <h3 class="fee-section-title">Fee Breakdown</h3>
        <div class="fee-row">
          <span class="fee-row-label">Platform Fee (3%)</span>
          <span class="fee-row-value" id="feePlatform">$0.75</span>
        </div>
        <div class="fee-divider"></div>
        <div class="fee-toggle-row">
          <div class="fee-toggle-copy">
            <div class="fee-toggle-title">Reinvest in Black Education</div>
            <div class="fee-percent" id="educationPctLabel">5%</div>
          </div>
          <label class="toggle-switch" aria-label="Reinvest in Black Education">
            <input type="checkbox" id="educationToggle" checked/>
            <span class="toggle-slider"></span>
          </label>
        </div>
        <div class="slider-row" id="educationSliderRow">
          <span class="slider-label">0%</span>
          <div class="dot-slider" id="educationSlider"></div>
          <span class="slider-label right">10%</span>
        </div>
        <div class="fee-row">
          <span class="fee-row-label" id="educationContribLabel">Education Contribution</span>
          <span class="fee-row-value" id="feeEducation">$1.25</span>
        </div>
        <div class="fee-divider"></div>
        <div class="fee-toggle-row">
          <div class="fee-toggle-copy">
            <div class="fee-toggle-title">Education Endowment</div>
            <div class="fee-percent" id="endowmentPctLabel">1%</div>
          </div>
          <label class="toggle-switch" aria-label="Education Endowment">
            <input type="checkbox" id="endowmentToggle" checked/>
            <span class="toggle-slider"></span>
          </label>
        </div>
        <div class="slider-row" id="endowmentSliderRow">
          <span class="slider-label">0%</span>
          <div class="dot-slider" id="endowmentSlider"></div>
          <span class="slider-label right">2%</span>
        </div>
        <div class="fee-row">
          <span class="fee-row-label" id="endowmentContribLabel">Endowment Contribution</span>
          <span class="fee-row-value" id="feeEndowment">$0.25</span>
        </div>
        <div class="fee-divider"></div>
        <div class="fee-row fee-org-row">
          <span class="fee-row-label" id="orgAmountLabel">Amount to ${orgName}</span>
          <span class="fee-row-value" id="feeOrgAmount">$22.75</span>
        </div>
        <div class="fee-row fee-total-row">
          <span class="fee-row-label">Total</span>
          <span class="fee-row-value" id="feeTotal">$25.00</span>
        </div>
      </div>

      <div class="summary-box" id="summaryBox"></div>
      <div class="err" id="errPay"></div>
      <div class="step-actions">
        <button type="button" class="btn-back-inline" id="btnPayBack">Previous</button>
        <button type="button" class="btn-green-arrow" id="submitBtn" style="margin-bottom:0;">
          <span id="submitBtnLabel">Pay securely<span class="btn-green-arrow-sub">Continue to Stripe checkout</span></span>
          ${arrowSvg}
        </button>
      </div>
    </section>
  </section>

  <footer class="page-footer">
    <p>Questions? Email <a href="mailto:${supportEmail}">${supportEmail}</a></p>
    <p class="footer-muted">GiveBlack: simplifying giving for Black organizations globally</p>
  </footer>
</main>

<script>
(function(){
  var STORAGE_KEY = 'gb_web_donate_' + ${JSON.stringify(c.id)};
  var PLATFORM_FEE_RATE = 0.03;
  var DEFAULT_EDUCATION_RATE = 0.05;
  var DEFAULT_ENDOWMENT_RATE = 0.01;
  var state = {
    mode: '',
    isAnonymous: true,
    email: '',
    name: '',
    message: '',
    accessToken: '',
    userId: '',
    step: 1,
    identityStep: 'signup',
    orgCode: '',
    resolvedPartner: null,
    partnerLookupError: null,
    educationEnabled: true,
    educationRate: DEFAULT_EDUCATION_RATE,
    endowmentEnabled: true,
    endowmentRate: DEFAULT_ENDOWMENT_RATE
  };
  try {
    var saved = sessionStorage.getItem(STORAGE_KEY);
    if (saved) Object.assign(state, JSON.parse(saved));
  } catch(e){}
  if(state.educationEnabled === undefined) state.educationEnabled = true;
  if(state.endowmentEnabled === undefined) state.endowmentEnabled = true;
  if(!state.educationRate) state.educationRate = DEFAULT_EDUCATION_RATE;
  if(!state.endowmentRate) state.endowmentRate = DEFAULT_ENDOWMENT_RATE;
  (function migrateStep(){
    if(state.step >= 4) state.step = 3;
    else if(state.step === 3 && state.identityStep !== 'login' && state.identityStep !== 'signup'){
      state.step = state.isAnonymous && !state.accessToken ? 3 : 2;
    }
    if(state.identityStep !== 'login' && state.identityStep !== 'signup') state.identityStep = 'signup';
  })();

  var campaignId = ${JSON.stringify(c.id)};
  var orgId = ${JSON.stringify(c.orgId)};
  var campaignTitle = ${JSON.stringify(c.title)};
  var orgNamePlain = ${JSON.stringify(c.orgName)};
  var sellerDefault = ${sellerJs};
  var apiCheckout = ${JSON.stringify(apiCheckout)};
  var apiDonationSession = ${JSON.stringify(apiDonationSession)};
  var apiGoogleAuth = ${JSON.stringify(apiGoogleAuth)};
  var googleClientId = ${JSON.stringify(googleClientId)};
  var googleRedirectUri = ${JSON.stringify(googleRedirectUri)};
  var apiLogin = ${JSON.stringify(apiLogin)};
  var apiSignup = ${JSON.stringify(apiSignup)};
  var apiFundLookupBase = ${JSON.stringify(apiFundLookupBase)};

  function roundMoney(n){ return Math.round(Number(n || 0) * 100) / 100; }
  function money(n){ return roundMoney(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' }); }

  function computeFees(amount){
    var gross = roundMoney(amount);
    var platformFee = roundMoney(gross * PLATFORM_FEE_RATE);
    var educationContribution = state.educationEnabled ? roundMoney(gross * state.educationRate) : 0;
    var endowmentContribution = state.endowmentEnabled ? roundMoney(gross * state.endowmentRate) : 0;
    var orgAmount = roundMoney(gross - platformFee - educationContribution - endowmentContribution);
    return { gross: gross, platformFee: platformFee, educationContribution: educationContribution, endowmentContribution: endowmentContribution, orgAmount: orgAmount };
  }

  function fundOrgLabel(){
    if(!state.resolvedPartner) return null;
    return state.resolvedPartner.organizationName || state.resolvedPartner.name || null;
  }

  function buildDotSlider(containerId, values, currentRate, onPick){
    var container = document.getElementById(containerId);
    if(!container) return;
    container.innerHTML = '';
    values.forEach(function(val){
      var rate = val / 100;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dot-slider-btn ' + (rate <= currentRate ? 'active ' : '') + (rate === currentRate ? 'size-lg' : 'size-sm');
      btn.setAttribute('aria-label', val + ' percent');
      btn.addEventListener('click', function(){ onPick(rate); });
      container.appendChild(btn);
    });
  }

  function renderPartnerBanner(){
    var el = document.getElementById('partnerBanner');
    if(!el) return;
    if(state.partnerLookupError){
      el.style.display = 'block';
      el.className = 'partner-banner error';
      el.textContent = state.partnerLookupError;
      return;
    }
    if(state.resolvedPartner){
      el.style.display = 'block';
      el.className = 'partner-banner';
      var label = fundOrgLabel() || state.resolvedPartner.name;
      el.innerHTML = 'Organizational code: <strong>' + escJs(label) + '</strong>';
      return;
    }
    el.style.display = 'none';
    el.textContent = '';
  }

  function renderFeeBreakdown(){
    var amount = Number(document.getElementById('amountInput').value || 0);
    var fees = computeFees(amount);
    var orgLabel = fundOrgLabel();
    var setText = function(id, text){ var el = document.getElementById(id); if(el) el.textContent = text; };
    setText('feePlatform', money(fees.platformFee));
    setText('feeEducation', money(fees.educationContribution));
    setText('feeEndowment', money(fees.endowmentContribution));
    setText('feeOrgAmount', money(fees.orgAmount));
    setText('feeTotal', money(fees.gross));
    setText('educationPctLabel', Math.round(state.educationRate * 100) + '%');
    setText('endowmentPctLabel', Math.round(state.endowmentRate * 100) + '%');
    setText('educationContribLabel', orgLabel && state.resolvedPartner && state.resolvedPartner.organizationId ? ('Education → ' + orgLabel) : 'Education Contribution');
    setText('endowmentContribLabel', orgLabel && state.resolvedPartner && state.resolvedPartner.organizationId ? ('Endowment → ' + orgLabel) : 'Endowment Contribution');
    setText('orgAmountLabel', 'Amount to ' + orgNamePlain);
    var eduToggle = document.getElementById('educationToggle');
    var endToggle = document.getElementById('endowmentToggle');
    if(eduToggle) eduToggle.checked = state.educationEnabled;
    if(endToggle) endToggle.checked = state.endowmentEnabled;
    var eduRow = document.getElementById('educationSliderRow');
    var endRow = document.getElementById('endowmentSliderRow');
    if(eduRow) eduRow.style.display = state.educationEnabled ? 'flex' : 'none';
    if(endRow) endRow.style.display = state.endowmentEnabled ? 'flex' : 'none';
    buildDotSlider('educationSlider', [0,1,2,3,4,5,6,7,8,9,10], state.educationRate, function(rate){
      state.educationRate = rate;
      persist();
      renderFeeBreakdown();
      renderSummary();
    });
    buildDotSlider('endowmentSlider', [0,1,2], state.endowmentRate, function(rate){
      state.endowmentRate = rate;
      persist();
      renderFeeBreakdown();
      renderSummary();
    });
    renderPartnerBanner();
    var payLabel = document.getElementById('submitBtnLabel');
    if(payLabel) payLabel.innerHTML = 'Pay ' + money(fees.gross) + '<span class="btn-green-arrow-sub">Continue to Stripe checkout</span>';
  }

  var partnerLookupTimer = null;
  function schedulePartnerLookup(code){
    if(partnerLookupTimer) clearTimeout(partnerLookupTimer);
    var trimmed = (code || '').trim();
    if(!trimmed){
      state.resolvedPartner = null;
      state.partnerLookupError = null;
      renderFeeBreakdown();
      return;
    }
    partnerLookupTimer = setTimeout(function(){
      fetch(apiFundLookupBase + encodeURIComponent(trimmed))
        .then(function(r){ return r.json().then(function(d){ return { ok: r.ok, data: d }; }); })
        .then(function(res){
          if(!res.ok){
            state.resolvedPartner = null;
            state.partnerLookupError = 'This organizational code is not recognized.';
          } else {
            state.resolvedPartner = res.data;
            state.partnerLookupError = null;
          }
          persist();
          renderFeeBreakdown();
        })
        .catch(function(){
          state.resolvedPartner = null;
          state.partnerLookupError = 'Could not verify code. Try again.';
          persist();
          renderFeeBreakdown();
        });
    }, 400);
  }

  function persist(){ try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch(e){} }
  function setError(id, msg){ var el = document.getElementById(id); if(el) el.textContent = msg || ''; }

  function panelIdFor(step){
    if(step === 1) return 'step-details';
    if(step === 2) return 'step-account';
    if(step === 3) return 'step-pay';
    return 'step-details';
  }

  function stepLabel(step, identityStep){
    if(step === 1) return 'Campaign';
    if(step === 2) return identityStep === 'signup' ? 'Create account' : 'Sign in';
    if(step === 3) return 'Pay';
    return 'Thank you';
  }

  function updateStepNav(step, identityStep){
    document.querySelectorAll('.wizard-step-item').forEach(function(item){
      var n = Number(item.getAttribute('data-step'));
      item.classList.remove('active','done','upcoming');
      if(n === step) item.classList.add('active');
      else if(n < step) item.classList.add('done');
      else item.classList.add('upcoming');
      item.setAttribute('aria-current', n === step ? 'step' : 'false');
    });
    var cur = document.getElementById('wizardCurrentLabel');
    var idStep = identityStep || state.identityStep;
    if(cur) cur.innerHTML = 'Step <strong>' + step + '</strong> of 4: <strong>' + escJs(stepLabel(step, idStep)) + '</strong>';
  }

  function setAuthTab(tab){
    state.identityStep = tab;
    persist();
    document.querySelectorAll('.auth-tab').forEach(function(t){
      var on = t.getAttribute('data-tab') === tab;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('.auth-panel').forEach(function(p){
      p.classList.toggle('active', p.getAttribute('data-tab') === tab);
    });
    setError('errLogin','');
    setError('errSignup','');
  }

  function bindPasswordToggle(btnId, inputId, eyeOn, eyeOff){
    var btn = document.getElementById(btnId);
    var input = document.getElementById(inputId);
    if(!btn || !input) return;
    btn.addEventListener('click', function(e){
      e.preventDefault();
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.innerHTML = show ? eyeOff : eyeOn;
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      btn.setAttribute('title', show ? 'Hide password' : 'Show password');
    });
  }

  function showStep(step, identityStep){
    state.step = step;
    if(identityStep) state.identityStep = identityStep;
    persist();
    var activeId = panelIdFor(step);
    document.querySelectorAll('.wizard-step').forEach(function(el){
      el.classList.toggle('active', el.id === activeId);
    });
    updateStepNav(step, state.identityStep);
    var back = document.getElementById('headerBack');
    if(back) back.classList.toggle('visible', step > 1);
    if(step === 2){
      setAuthTab(state.identityStep || 'signup');
      if(state.accessToken) showSignedIn();
    }
    if(step === 3) renderSummary();
    window.scrollTo(0, 0);
  }

  function startGoogleRedirect(identityStep){
    if(!googleClientId){
      var errId = identityStep === 'signup' ? 'errSignup' : 'errLogin';
      setError(errId, 'Google sign-in is not configured.');
      return;
    }
    setError('errLogin','');
    setError('errSignup','');
    try {
      sessionStorage.setItem('gb_google_oauth_ctx', JSON.stringify({
        campaignId: campaignId,
        identityStep: identityStep,
        returnPath: '/c/' + campaignId + '/web'
      }));
    } catch(e){}
    var nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    var params = new URLSearchParams({
      client_id: googleClientId,
      redirect_uri: googleRedirectUri,
      response_type: 'id_token',
      scope: 'openid email profile',
      nonce: nonce,
      prompt: 'select_account'
    });
    window.location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + params.toString());
  }

  function applyAuthSuccess(data){
    state.accessToken = data.accessToken || '';
    state.userId = (data.user && data.user.id) || '';
    state.email = (data.user && data.user.email) ? data.user.email : '';
    state.name = (data.user && data.user.name) || '';
    state.isAnonymous = false;
    state.mode = 'account';
    persist();
  }

  function showSignedIn(){
    var badge = document.getElementById('signedInBadgeAuth');
    if(badge){
      badge.style.display = 'inline-flex';
      badge.textContent = 'Signed in as ' + (state.email || 'donor');
    }
    var block = document.getElementById('authBlock');
    if(block) block.style.display = 'none';
    setTimeout(function(){ showStep(3); }, 400);
  }

  function renderSummary(){
    var amount = Number(document.getElementById('amountInput').value || 0);
    var fees = computeFees(amount);
    var donorLabel = state.isAnonymous ? (state.name ? state.name + ' (anonymous)' : 'Anonymous') : (state.name || 'Donor');
    document.getElementById('summaryBox').innerHTML =
      '<div class="summary-total">' + money(fees.gross) + '</div>' +
      '<div class="summary-row"><span>Campaign</span><span>' + escJs(campaignTitle) + '</span></div>' +
      '<div class="summary-row"><span>Organization</span><span>' + escJs(orgNamePlain) + '</span></div>' +
      '<div class="summary-row"><span>Donor</span><span>' + escJs(donorLabel) + '</span></div>' +
      '<div class="summary-row"><span>Receipt email</span><span>' + escJs(state.email || (state.isAnonymous ? 'None' : '')) + '</span></div>';
    renderFeeBreakdown();
  }

  function escJs(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;'); }

  function goPrevious(){
    if(state.step === 3) showStep(2, state.identityStep);
    else if(state.step === 2) showStep(1);
  }

  document.getElementById('headerBack').addEventListener('click', goPrevious);

  document.getElementById('btnDonateStart').addEventListener('click', function(){
    if(${JSON.stringify(c.status)} !== 'active') return;
    showStep(2, 'signup');
  });

  document.getElementById('switchToSignup').addEventListener('click', function(){ setAuthTab('signup'); });
  document.getElementById('switchToSignin').addEventListener('click', function(){ setAuthTab('login'); });

  document.getElementById('btnSkipAnonymous').addEventListener('click', function(){
    state.mode = 'anonymous';
    state.isAnonymous = true;
    state.accessToken = '';
    state.userId = '';
    state.email = '';
    state.name = '';
    persist();
    showStep(3);
  });

  document.querySelectorAll('.auth-tab').forEach(function(tab){
    tab.addEventListener('click', function(){
      setAuthTab(tab.getAttribute('data-tab') || 'signup');
    });
  });

  bindPasswordToggle('loginPwToggle', 'loginPassword', ${JSON.stringify(iconEye)}, ${JSON.stringify(iconEyeOff)});
  bindPasswordToggle('signupPwToggle', 'signupPassword', ${JSON.stringify(iconEye)}, ${JSON.stringify(iconEyeOff)});

  document.querySelectorAll('.btn-back-inline[data-goto]').forEach(function(btn){
    btn.addEventListener('click', function(){
      var g = btn.getAttribute('data-goto');
      if(g === '1') showStep(1);
    });
  });

  document.getElementById('btnPayBack').addEventListener('click', goPrevious);

  document.getElementById('loginForm').addEventListener('submit', async function(e){
    e.preventDefault();
    setError('errLogin','');
    var email = (document.getElementById('loginEmail').value || '').trim();
    var password = document.getElementById('loginPassword').value || '';
    var btn = e.target.querySelector('button[type="submit"]');
    if(btn) btn.disabled = true;
    try {
      var res = await fetch(apiLogin, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: email, password: password, loginAs: 'donor' })
      });
      var data = await res.json().catch(function(){ return {}; });
      if(!res.ok) throw new Error((data && data.error) || 'Sign in failed');
      if(data.user && data.user.role && data.user.role !== 'donor'){
        throw new Error('This account is for organizations. Use a donor account or create one.');
      }
      applyAuthSuccess(data);
      showSignedIn();
    } catch(err){
      setError('errLogin', err.message || 'Sign in failed');
      if(btn){ btn.disabled = false; }
    }
  });

  document.getElementById('signupForm').addEventListener('submit', async function(e){
    e.preventDefault();
    setError('errSignup','');
    var name = (document.getElementById('signupName').value || '').trim();
    var email = (document.getElementById('signupEmail').value || '').trim();
    var password = document.getElementById('signupPassword').value || '';
    if(password.length < 6){ setError('errSignup','Password must be at least 6 characters.'); return; }
    var btn = e.target.querySelector('button[type="submit"]');
    if(btn) btn.disabled = true;
    try {
      var res = await fetch(apiSignup, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: email, password: password, name: name })
      });
      var data = await res.json().catch(function(){ return {}; });
      if(!res.ok) throw new Error((data && data.error) || 'Could not create account');
      applyAuthSuccess(data);
      showSignedIn();
    } catch(err){
      setError('errSignup', err.message || 'Could not create account');
      if(btn){ btn.disabled = false; }
    }
  });

  var chips = document.getElementById('amountChips');
  var amountInput = document.getElementById('amountInput');
  chips.addEventListener('click', function(e){
    var t = e.target;
    if(!t.classList || !t.classList.contains('chip')) return;
    chips.querySelectorAll('.chip').forEach(function(c){ c.classList.remove('active'); });
    t.classList.add('active');
    var amt = t.getAttribute('data-amount');
    if(amt === 'custom'){ amountInput.focus(); amountInput.select(); }
    else amountInput.value = amt;
    renderSummary();
  });
  amountInput.addEventListener('input', function(){
    var v = Number(amountInput.value || 0);
    chips.querySelectorAll('.chip').forEach(function(c){
      c.classList.toggle('active', c.getAttribute('data-amount') === String(v));
    });
    var custom = chips.querySelector('[data-amount="custom"]');
    if(custom && [25,50,100].indexOf(v) === -1) custom.classList.add('active');
    renderSummary();
  });

  var orgCodeInput = document.getElementById('orgCodeInput');
  if(orgCodeInput){
    orgCodeInput.value = state.orgCode || '';
    orgCodeInput.addEventListener('input', function(){
      state.orgCode = (orgCodeInput.value || '').trim();
      persist();
      schedulePartnerLookup(state.orgCode);
    });
    if(state.orgCode) schedulePartnerLookup(state.orgCode);
    else {
      try {
        var urlCode = new URLSearchParams(window.location.search).get('code');
        if(urlCode){
          orgCodeInput.value = urlCode;
          state.orgCode = urlCode.trim();
          persist();
          schedulePartnerLookup(state.orgCode);
        }
      } catch(e){}
    }
  }

  var educationToggle = document.getElementById('educationToggle');
  if(educationToggle){
    educationToggle.addEventListener('change', function(){
      state.educationEnabled = educationToggle.checked;
      persist();
      renderFeeBreakdown();
      renderSummary();
    });
  }
  var endowmentToggle = document.getElementById('endowmentToggle');
  if(endowmentToggle){
    endowmentToggle.addEventListener('change', function(){
      state.endowmentEnabled = endowmentToggle.checked;
      persist();
      renderFeeBreakdown();
      renderSummary();
    });
  }

  var btnGoogleLogin = document.getElementById('btnGoogleLogin');
  if(btnGoogleLogin) btnGoogleLogin.addEventListener('click', function(){ startGoogleRedirect('login'); });
  var btnGoogleSignup = document.getElementById('btnGoogleSignup');
  if(btnGoogleSignup) btnGoogleSignup.addEventListener('click', function(){ startGoogleRedirect('signup'); });

  document.getElementById('submitBtn').addEventListener('click', async function(){
    setError('errPay','');
    var amount = Number(amountInput.value || 0);
    if(!amount || amount < 1){ setError('errPay','Please enter an amount of at least $1.'); return; }
    if(!state.isAnonymous && !state.email && !state.accessToken){ setError('errPay','Email is required.'); return; }
    var btn = document.getElementById('submitBtn');
    btn.disabled = true;
    var payLabel = document.getElementById('submitBtnLabel');
    if(payLabel) payLabel.textContent = 'Starting checkout…';
    try {
      var authHeaders = { 'content-type': 'application/json' };
      if(state.accessToken) authHeaders['authorization'] = 'Bearer ' + state.accessToken;
      var sessionRes = await fetch(apiDonationSession, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          orgId: orgId, campaignId: campaignId, amount: amount, currency: 'usd',
          email: state.email || undefined, source: 'campaign_page'
        })
      });
      var sessionData = await sessionRes.json().catch(function(){ return {}; });
      if(!sessionRes.ok){
        setError('errPay', (sessionData && sessionData.error) || 'Could not start checkout');
        btn.disabled = false;
        renderSummary();
        return;
      }
      var payload = {
        campaignId: campaignId, orgId: orgId, amount: amount, currency: 'usd',
        donorEmail: state.email || undefined,
        donorName: state.isAnonymous ? undefined : (state.name || undefined),
        isAnonymous: state.isAnonymous,
        donationSessionToken: sessionData.token,
        reinvestOptIn: state.educationEnabled,
        reinvestPct: Math.round(state.educationRate * 1000) / 10,
        endowmentOptIn: state.endowmentEnabled,
        endowmentPct: Math.round(state.endowmentRate * 1000) / 10
      };
      var orgCode = (state.resolvedPartner && state.resolvedPartner.code) || (state.orgCode || '').trim();
      if(orgCode) payload.organizationalCode = orgCode;
      var seller = sellerDefault;
      if(seller) payload.sellerCode = seller;
      var checkoutHeaders = { 'content-type': 'application/json' };
      if(state.accessToken) checkoutHeaders['authorization'] = 'Bearer ' + state.accessToken;
      var res = await fetch(apiCheckout, { method: 'POST', headers: checkoutHeaders, body: JSON.stringify(payload) });
      var data = await res.json().catch(function(){ return {}; });
      if(!res.ok){
        setError('errPay', (data && data.error) || 'Checkout failed');
        btn.disabled = false;
        renderSummary();
        return;
      }
      if(data && data.url){ window.location.href = data.url; return; }
      setError('errPay','Checkout failed: missing redirect URL');
      btn.disabled = false;
      renderSummary();
    } catch(ex){
      setError('errPay','Network error. Please try again.');
      btn.disabled = false;
      renderSummary();
    }
  });

  if(${opts.showCancelled ? "true" : "false"} && state.step >= 2){
    showStep(state.step >= 3 ? 3 : 2, state.identityStep || 'signup');
  } else if(state.step > 1){
    showStep(state.step, state.identityStep || 'signup');
  } else {
    renderFeeBreakdown();
  }
})();
</script>
</body></html>`;
}

/** Google OAuth redirect callback for web donate (implicit id_token flow). */
export function webGoogleOAuthCallbackPage(baseUrl: string): string {
  const baseTrimmed = baseUrl.replace(/\/$/, "");
  const apiGoogleAuth = `${baseTrimmed}/api/auth/oauth/google`;
  const logoUrl = escHtml(`${baseTrimmed}/app/assets/giveblack-wordmark-dark.png`);

  return `<!DOCTYPE html>
<html lang="en" class="dark"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="theme-color" content="#09090b"/>
<title>Signing in | GiveBlack</title>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap" rel="stylesheet"/>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;font-family:'Poppins',system-ui,sans-serif;background:#09090b;color:#fafafa;-webkit-font-smoothing:antialiased;}
.card{max-width:420px;width:100%;text-align:center;padding:32px 24px;border-radius:24px;background:rgba(39,39,42,0.55);border:1px solid rgba(255,255,255,0.1);}
.wordmark{height:32px;width:auto;margin-bottom:24px;}
.status{font-size:15px;color:rgba(212,212,216,0.95);line-height:1.5;margin-bottom:16px;}
.err{color:#f87171;font-size:14px;margin-top:12px;}
.btn{display:inline-block;margin-top:16px;padding:14px 22px;border-radius:14px;background:#1cbf72;color:#fff;font-weight:700;text-decoration:none;font-size:14px;}
</style>
</head><body>
<div class="card">
  <img src="${logoUrl}" alt="GiveBlack" class="wordmark" width="140" height="32"/>
  <p class="status" id="status">Completing Google sign-in…</p>
  <p class="err" id="err"></p>
  <a class="btn" id="backLink" href="/" style="display:none">Back to GiveBlack</a>
</div>
<script>
(function(){
  var apiGoogleAuth = ${JSON.stringify(apiGoogleAuth)};

  function parseHash(hash){
    var h = (hash || '').replace(/^#/, '');
    var params = new URLSearchParams(h);
    var out = {};
    params.forEach(function(v, k){ out[k] = v; });
    return out;
  }

  function setErr(msg, returnPath){
    document.getElementById('status').textContent = 'Sign-in could not be completed.';
    document.getElementById('err').textContent = msg || 'Google sign-in failed.';
    var link = document.getElementById('backLink');
    if(link && returnPath){
      link.href = returnPath;
      link.textContent = 'Return to donation';
      link.style.display = 'inline-block';
    }
  }

  var hashParams = parseHash(window.location.hash);
  var idToken = hashParams.id_token;
  var oauthErr = hashParams.error_description || hashParams.error;

  var ctx = {};
  try { ctx = JSON.parse(sessionStorage.getItem('gb_google_oauth_ctx') || '{}'); } catch(e){}

  var campaignId = ctx.campaignId || '';
  var returnPath = ctx.returnPath || (campaignId ? '/c/' + campaignId + '/web' : '/');
  var storageKey = campaignId ? 'gb_web_donate_' + campaignId : '';

  if(oauthErr){
    setErr(String(oauthErr), returnPath);
    return;
  }
  if(!idToken){
    setErr('Missing Google token. Please try again.', returnPath);
    return;
  }

  fetch(apiGoogleAuth, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idToken: idToken })
  }).then(function(r){ return r.json().then(function(d){ return { ok: r.ok, data: d }; }); })
  .then(function(res){
    if(!res.ok) throw new Error((res.data && res.data.error) || 'Google sign-in failed');
    var data = res.data;
    if(storageKey){
      var state = {};
      try { state = JSON.parse(sessionStorage.getItem(storageKey) || '{}'); } catch(e){}
      state.accessToken = data.accessToken || '';
      state.userId = (data.user && data.user.id) || '';
      state.email = (data.user && data.user.email) || '';
      state.name = (data.user && data.user.name) || '';
      state.isAnonymous = false;
      state.mode = 'account';
      state.step = 3;
      state.identityStep = ctx.identityStep || 'login';
      try { sessionStorage.setItem(storageKey, JSON.stringify(state)); } catch(e){}
    }
    try { sessionStorage.removeItem('gb_google_oauth_ctx'); } catch(e){}
    window.location.replace(returnPath);
  }).catch(function(err){
    setErr(err.message || 'Google sign-in failed', returnPath);
  });
})();
</script>
</body></html>`;
}
