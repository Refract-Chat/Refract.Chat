import React, { useEffect } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { AppLoading } from "../components/AppLoading";
import { messageLinks } from "../lib/messageLinks";

/**
 * Where a message link lands, once signed in: the message is looked up (only
 * found for someone who can read it), then the app opens on it. One that
 * can't be found says so and opens the app as it was.
 */
export default function MessageLinkPage(): React.JSX.Element {
  const { guid = "" } = useParams<{ guid: string }>();
  const navigate = useNavigate();

  useEffect(() => {
    let current = true;
    void messageLinks.open(guid).finally(() => {
      if (current) navigate("/", { replace: true });
    });
    return () => {
      current = false;
    };
  }, [guid, navigate]);

  return <AppLoading stage="message" />;
}
