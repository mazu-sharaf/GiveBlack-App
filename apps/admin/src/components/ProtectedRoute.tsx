import { Navigate } from "react-router-dom";
import { clearStaleSession, hasValidSession } from "@/lib/admin-auth";

export const ProtectedRoute = ({ children }: { children: React.ReactNode }) => {
  clearStaleSession();
  if (!hasValidSession()) return <Navigate to="/login" replace />;
  return <>{children}</>;
};
