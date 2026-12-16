import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { api } from "@refract-chat/sdk";
import AddEmailPage from "../../src/pages/AddEmailPage";
import ChangeEmailPage from "../../src/pages/ChangeEmailPage";

const pages = { "add-email": AddEmailPage, "change-email": ChangeEmailPage };
const Page = pages[new URLSearchParams(location.search).get("page") as keyof typeof pages];

let settle: { resolve: (value: any) => void; reject: (error: unknown) => void };
const control = {
  requests: 0,
  remount: () => {},
  succeed: () => settle.resolve({}),
  fail: (message: string) => settle.reject({ response: { data: { code: "invalid_token", message } } }),
};
(window as any).emailLinkTest = control;

const held = () =>
  new Promise<any>((resolve, reject) => {
    control.requests += 1;
    settle = { resolve, reject };
  });
api.auth.completeAddEmail = held;
api.auth.completeEmailChange = held;

function Harness() {
  // what AccountBoundary does when the session restores during the request
  const [mount, setMount] = useState(0);
  control.remount = () => setMount((value) => value + 1);
  return <Page key={mount} />;
}

createRoot(document.getElementById("root")!).render(
  <MemoryRouter initialEntries={["/link?validationToken=spent-once"]}>
    <Harness />
  </MemoryRouter>,
);
