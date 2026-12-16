import { useEffect } from "react";

import { shownStreams, type ShownWhere } from "../lib/streamViewers";

/**
 * Counts this client as watching a sharer's stream while the calling
 * component draws it. Pass undefined while it is not drawing one.
 */
export function useShownStream(sharerIdentity: string | undefined, where: ShownWhere = "page") {
  useEffect(() => (sharerIdentity ? shownStreams.show(sharerIdentity, where) : undefined), [sharerIdentity, where]);
}
