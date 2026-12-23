import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import "@fortawesome/fontawesome-free/css/all.min.css";
import { clearStaleSession } from "@/lib/admin-auth";

document.documentElement.classList.add("dark");
clearStaleSession();

window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  const root = document.getElementById("root");
  if (!root) return;
  root.innerHTML = `
    <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#0b0f14;color:#e8eaed;font-family:system-ui,sans-serif;text-align:center">
      <div style="max-width:420px">
        <h1 style="font-size:20px;margin:0 0 12px">Admin panel update required</h1>
        <p style="margin:0 0 16px;color:#9aa0a6;line-height:1.5">
          Your browser is using an old cached version. Hard refresh the page
          (Ctrl+Shift+R or Cmd+Shift+R), or open this site in a private window.
        </p>
        <button type="button" onclick="location.reload()" style="padding:10px 16px;border-radius:8px;border:0;background:#1cbf72;color:#04140a;font-weight:600;cursor:pointer">
          Reload now
        </button>
      </div>
    </div>
  `;
});

createRoot(document.getElementById("root")!).render(<App />);
