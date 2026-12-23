import { useEffect, useState } from "react";
import { getOrgInvitationInfo, sendOrgInvitation } from "@/lib/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { Building2, Copy, ExternalLink, Link2, Send } from "lucide-react";

export default function OrgInvitationsPage() {
  const [signupUrl, setSignupUrl] = useState("https://org.giveblackapp.com/signup");
  const [loginUrl, setLoginUrl] = useState("https://org.giveblackapp.com/login");
  const [email, setEmail] = useState("");
  const [contactName, setContactName] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  const [personalMessage, setPersonalMessage] = useState("");
  const [sending, setSending] = useState(false);

  useEffect(() => {
    getOrgInvitationInfo()
      .then((info) => {
        setSignupUrl(info.signupUrl);
        setLoginUrl(info.loginUrl);
      })
      .catch(() => {
        /* keep defaults */
      });
  }, []);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(signupUrl);
      toast.success("Signup link copied");
    } catch {
      toast.error("Could not copy link");
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const to = email.trim().toLowerCase();
    if (!to) {
      toast.error("Enter a recipient email");
      return;
    }
    setSending(true);
    try {
      const res = await sendOrgInvitation({
        email: to,
        contactName: contactName.trim() || undefined,
        organizationName: organizationName.trim() || undefined,
        personalMessage: personalMessage.trim() || undefined,
      });
      toast.success(res.message || "Invitation sent");
      setEmail("");
      setContactName("");
      setOrganizationName("");
      setPersonalMessage("");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to send invitation");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Organization invitations</h1>
        <p className="mt-1 text-muted-foreground">
          Invite organizations to request access and register on the GiveBlack org portal.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <Link2 className="h-5 w-5" />
            Signup link
          </CardTitle>
          <CardDescription>
            Share this link so organizations can start charity registration. They complete the 5-step signup and
            your team approves the request in Charity Requests.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <Input readOnly value={signupUrl} className="font-mono text-sm" />
            <div className="flex shrink-0 gap-2">
              <Button type="button" variant="outline" onClick={copyLink}>
                <Copy className="mr-2 h-4 w-4" />
                Copy
              </Button>
              <Button type="button" variant="outline" asChild>
                <a href={signupUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="mr-2 h-4 w-4" />
                  Open
                </a>
              </Button>
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            After approval, organizations sign in at{" "}
            <a href={loginUrl} className="text-primary hover:underline" target="_blank" rel="noopener noreferrer">
              {loginUrl.replace(/^https?:\/\//, "")}
            </a>
            .
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <Send className="h-5 w-5" />
            Send invitation email
          </CardTitle>
          <CardDescription>
            Email includes the signup link, onboarding steps, and support contact. Sent from GiveBlack with reply-to
            support.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSend} className="space-y-4 max-w-xl">
            <div className="space-y-2">
              <Label htmlFor="org-invite-email">Recipient email *</Label>
              <Input
                id="org-invite-email"
                type="email"
                placeholder="founder@organization.org"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="org-invite-name">Contact name</Label>
                <Input
                  id="org-invite-name"
                  placeholder="Jane Doe"
                  value={contactName}
                  onChange={(e) => setContactName(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="org-invite-org">Organization name</Label>
                <Input
                  id="org-invite-org"
                  placeholder="B1aQK"
                  value={organizationName}
                  onChange={(e) => setOrganizationName(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="org-invite-message">Personal note (optional)</Label>
              <Textarea
                id="org-invite-message"
                placeholder="Add a short custom message that appears at the top of the email..."
                value={personalMessage}
                onChange={(e) => setPersonalMessage(e.target.value)}
                rows={4}
              />
            </div>
            <Button type="submit" disabled={sending}>
              <Building2 className="mr-2 h-4 w-4" />
              {sending ? "Sending…" : "Send invitation"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
