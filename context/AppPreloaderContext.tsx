import React, { createContext, useContext } from "react";
import { useAppBootstrap } from "@/lib/use-app-bootstrap";
import { useNetworkOnline } from "@/lib/use-network-online";

type AppPreloaderContextValue = ReturnType<typeof useAppBootstrap> & {
  isOnline: boolean;
  isInternetConfirmedOnline: boolean;
  isNetworkChecked: boolean;
};

const AppPreloaderContext = createContext<AppPreloaderContextValue | null>(null);

export function AppPreloaderProvider({ children }: { children: React.ReactNode }) {
  const { isOnline, isInternetConfirmedOnline, isNetworkChecked } = useNetworkOnline();
  const bootstrap = useAppBootstrap();

  return (
    <AppPreloaderContext.Provider
      value={{
        ...bootstrap,
        isOnline,
        isInternetConfirmedOnline,
        isNetworkChecked,
      }}
    >
      {children}
    </AppPreloaderContext.Provider>
  );
}

export function useAppPreloaderState() {
  const ctx = useContext(AppPreloaderContext);
  if (!ctx) {
    throw new Error("useAppPreloaderState must be used within AppPreloaderProvider");
  }
  return ctx;
}
