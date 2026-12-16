import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { getElectronDefaultServerUrl, storage } from "../lib/storage";
import { usePageTitle } from "../hooks/usePageTitle";
import { normalizeInstanceDomain, api } from "@refract-chat/sdk";

const appIcon = `${import.meta.env.BASE_URL}brand/standard/icon-256.png`;

export default function ServerSetupPage() {
  usePageTitle("Setup Server");
  const navigate = useNavigate();
  const [serverUrl, setServerUrlInput] = useState(storage.get("serverUrl") || getElectronDefaultServerUrl());
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    let cleanUrl = serverUrl.trim();

    if (!cleanUrl) {
      setError("Please enter a server URL");
      return;
    }

    // default to https if no protocol specified
    if (!cleanUrl.startsWith("http://") && !cleanUrl.startsWith("https://")) {
      cleanUrl = `https://${cleanUrl}`;
    }

    // saved and used as the API base, so an international name has to be its xn-- form
    cleanUrl = cleanUrl.replace(
      /^(https?:\/\/)([^/]+)/,
      (_, scheme, host) => scheme + (normalizeInstanceDomain(host) ?? host),
    );

    // clean trailing slashes
    cleanUrl = cleanUrl.replace(/\/+$/, "");

    // save server URL in local storage
    storage.set("serverUrl", cleanUrl);

    api.setBaseURL(`${cleanUrl}/api/v1`);

    // navigate to login
    navigate("/login");
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        {/* Header */}
        <div className="text-center mb-8">
          <img src={appIcon} alt="Refract" className="w-16 h-16 mx-auto mb-4 rounded-lg" />
          <h1 className="text-3xl font-bold text-white mb-2">Refract</h1>
          <p className="text-white/60">Setup Your Server</p>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-6 bg-slate-800/40 rounded-lg p-6 border border-white/10">
          <div className="space-y-2">
            <Label htmlFor="serverUrl" className="text-white/90">
              Server URL
            </Label>
            <Input
              id="serverUrl"
              type="text"
              value={serverUrl}
              onChange={(e) => {
                setServerUrlInput(e.target.value);
                setError(null);
              }}
              placeholder="https://refract.chat"
              autoFocus
              className="bg-white/5 border-white/20 text-white placeholder:text-white/40"
            />
            <p className="text-xs text-white/50 mt-2">
              Enter your Refract server URL with protocol (https:// or http://). Defaults to https:// if not specified.
            </p>
          </div>

          {/* Error */}
          {error && (
            <div className="rounded-md bg-red-500/10 border border-red-500/30 p-3">
              <p className="text-sm text-red-400">{error}</p>
            </div>
          )}

          {/* Submit Button */}
          <Button type="submit" className="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-medium">
            Continue to Login
          </Button>
        </form>
      </div>
    </div>
  );
}
