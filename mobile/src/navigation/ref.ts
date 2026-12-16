import { createNavigationContainerRef } from "@react-navigation/native";

import type { RootStackParamList } from "./types";

/** For code outside a screen, like answering a call, that has to open one. */
export const navigationRef = createNavigationContainerRef<RootStackParamList>();
