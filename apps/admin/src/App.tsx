import { lazy, Suspense } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { GoogleOAuthProvider } from "@react-oauth/google";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { RoleGuard } from "@/components/RoleGuard";
import { AdminLayout } from "@/components/AdminLayout";
import Login from "./pages/Login";
import OAuth2Redirect from "./pages/OAuth2Redirect";
import NotFound from "./pages/NotFound";

// Each page loads on demand so sign-in stays fast.
const Dashboard = lazy(() => import("./pages/admin/Dashboard"));
const UsersPage = lazy(() => import("./pages/admin/UsersPage"));
const OrganizationsPage = lazy(() => import("./pages/admin/OrganizationsPage"));
const OrganizationDetailPage = lazy(() => import("./pages/admin/OrganizationDetailPage"));
const DonationsPage = lazy(() => import("./pages/admin/DonationsPage"));
const CampaignsPage = lazy(() => import("./pages/admin/CampaignsPage"));
const CampaignDetailPage = lazy(() => import("./pages/admin/CampaignDetailPage"));
const CommunityCampaignsPage = lazy(() => import("./pages/admin/CommunityCampaignsPage"));
const CommunityCampaignDetailPage = lazy(() => import("./pages/admin/CommunityCampaignDetailPage"));
const CharityRequestsPage = lazy(() => import("./pages/admin/CharityRequestsPage"));
const SubscriptionsPage = lazy(() => import("./pages/admin/SubscriptionsPage"));
const VolunteersPage = lazy(() => import("./pages/admin/VolunteersPage"));
const CategoriesPage = lazy(() => import("./pages/admin/CategoriesPage"));
const LedgerPage = lazy(() => import("./pages/admin/LedgerPage"));
const GiveBlackFinancialsPage = lazy(() => import("./pages/admin/GiveBlackFinancialsPage"));
const FundReleasePage = lazy(() => import("./pages/admin/FundReleasePage"));
const TransactionsPage = lazy(() => import("./pages/admin/TransactionsPage"));
const StaffPage = lazy(() => import("./pages/admin/StaffPage"));
const AdminEmailsPage = lazy(() => import("./pages/admin/AdminEmailsPage"));
const OrgInvitationsPage = lazy(() => import("./pages/admin/OrgInvitationsPage"));
const BroadcastNotificationsPage = lazy(() => import("./pages/admin/BroadcastNotificationsPage"));
const SettingsPage = lazy(() => import("./pages/admin/SettingsPage"));
const EducationPartnersPage = lazy(() => import("./pages/admin/EducationPartnersPage"));
const DonorDetailPage = lazy(() => import("./pages/admin/DonorDetailPage"));
const CampaignPublicPage = lazy(() => import("./pages/CampaignPublicPage"));

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 30_000 } },
});

const AdminPage = ({ children }: { children: React.ReactNode }) => (
  <ProtectedRoute>
    <RoleGuard>
      <AdminLayout>
        <Suspense fallback={<div className="flex min-h-[50vh] items-center justify-center text-sm text-muted-foreground" role="status">Loading…</div>}>{children}</Suspense>
      </AdminLayout>
    </RoleGuard>
  </ProtectedRoute>
);

const App = () => (
  <HelmetProvider>
    <GoogleOAuthProvider clientId={import.meta.env.VITE_ADMIN_GOOGLE_CLIENT_ID || ""}>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Toaster />
          <Sonner />
          <BrowserRouter>
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route path="/oauth2redirect" element={<OAuth2Redirect />} />
              <Route path="/c/:slug" element={<Suspense fallback={null}><CampaignPublicPage /></Suspense>} />
              <Route path="/" element={<AdminPage><Dashboard /></AdminPage>} />
              <Route path="/users" element={<AdminPage><UsersPage /></AdminPage>} />
              <Route path="/organizations" element={<AdminPage><OrganizationsPage /></AdminPage>} />
              <Route path="/organizations/:id" element={<AdminPage><OrganizationDetailPage /></AdminPage>} />
              <Route path="/donations" element={<AdminPage><DonationsPage /></AdminPage>} />
              <Route path="/donors/:email" element={<AdminPage><DonorDetailPage /></AdminPage>} />
              <Route path="/campaigns" element={<AdminPage><CampaignsPage /></AdminPage>} />
              <Route path="/campaigns/:id" element={<AdminPage><CampaignDetailPage /></AdminPage>} />
              <Route path="/community-campaigns" element={<AdminPage><CommunityCampaignsPage /></AdminPage>} />
              <Route path="/community-campaigns/:id" element={<AdminPage><CommunityCampaignDetailPage /></AdminPage>} />
              <Route path="/charity-requests" element={<AdminPage><CharityRequestsPage /></AdminPage>} />
              <Route path="/subscriptions" element={<AdminPage><SubscriptionsPage /></AdminPage>} />
              <Route path="/volunteers" element={<AdminPage><VolunteersPage /></AdminPage>} />
              <Route path="/categories" element={<AdminPage><CategoriesPage /></AdminPage>} />
              <Route path="/ledger" element={<AdminPage><LedgerPage /></AdminPage>} />
              <Route path="/giveblack-financials" element={<AdminPage><GiveBlackFinancialsPage /></AdminPage>} />
              <Route path="/fund-release" element={<AdminPage><FundReleasePage /></AdminPage>} />
              <Route path="/transactions" element={<AdminPage><TransactionsPage /></AdminPage>} />
              <Route path="/staff" element={<AdminPage><StaffPage /></AdminPage>} />
              <Route path="/admin-emails" element={<AdminPage><AdminEmailsPage /></AdminPage>} />
              <Route path="/org-invitations" element={<AdminPage><OrgInvitationsPage /></AdminPage>} />
              <Route path="/broadcast" element={<AdminPage><BroadcastNotificationsPage /></AdminPage>} />
              <Route path="/education-partners" element={<AdminPage><EducationPartnersPage /></AdminPage>} />
              <Route path="/settings" element={<AdminPage><SettingsPage /></AdminPage>} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </BrowserRouter>
        </TooltipProvider>
      </QueryClientProvider>
    </GoogleOAuthProvider>
  </HelmetProvider>
);

export default App;
