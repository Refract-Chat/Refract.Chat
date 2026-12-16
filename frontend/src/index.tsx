// first, so every module that formats a date as it loads already follows the system's format
import "./lib/systemDateFormat";
import React from "react";
import ReactDOM from "react-dom/client";

import { api } from "@refract-chat/sdk";
import { electronAPI } from "./lib/electron";
import { resolveApiBaseUrl } from "./lib/storage";

import App from "./App";
import "./styles/index.css";

// Disable native browser context menu so only app context menus appear
document.addEventListener("contextmenu", (e) => e.preventDefault());

// initialize api base url for electron connections
if (electronAPI.isElectron()) {
  const baseURL = resolveApiBaseUrl();
  if (baseURL) {
    console.debug("Setting API base URL for Electron:", baseURL);
    api.setBaseURL(baseURL);
  }
}

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
