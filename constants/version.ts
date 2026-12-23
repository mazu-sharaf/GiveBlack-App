import Constants from "expo-constants";

/** Matches `expo.version` in app.json for the installed native build. */
export const APP_VERSION = Constants.expoConfig?.version?.trim() || "0.0.0";
