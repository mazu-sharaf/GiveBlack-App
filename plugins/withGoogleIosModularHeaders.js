const { withDangerousMod, createRunOncePlugin } = require("expo/config-plugins");
const fs = require("fs");
const path = require("path");

const MODULAR_HEADER_PODS = ["GoogleUtilities", "RecaptchaInterop"];

/**
 * Google Sign-In 9.x pulls AppCheckCore, which needs modular headers on its
 * Obj-C dependencies when `useFrameworks: static` is enabled (Expo SDK 54).
 */
function withGoogleIosModularHeaders(config) {
  return withDangerousMod(config, [
    "ios",
    async (config) => {
      const podfilePath = path.join(config.modRequest.platformProjectRoot, "Podfile");
      let contents = fs.readFileSync(podfilePath, "utf8");

      const marker = "config = use_native_modules!(config_command)";
      const podLines = MODULAR_HEADER_PODS.map(
        (name) => `  pod '${name}', :modular_headers => true`
      ).join("\n");

      if (!contents.includes("pod 'GoogleUtilities', :modular_headers => true")) {
        contents = contents.replace(marker, `${marker}\n\n${podLines}`);
      }

      fs.writeFileSync(podfilePath, contents);
      return config;
    },
  ]);
}

module.exports = createRunOncePlugin(
  withGoogleIosModularHeaders,
  "with-google-ios-modular-headers",
  "1.0.0"
);
