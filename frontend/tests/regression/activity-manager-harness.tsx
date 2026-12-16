import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import { ActivityManager } from "../../src/components/activities/ActivityManager";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <main className="mx-auto max-w-3xl p-6">
    <ActivityManager />
    <Toaster />
  </main>,
);
