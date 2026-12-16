import { registerRootComponent } from "expo";
import { registerGlobals } from "@livekit/react-native";
import { api, ClientKind } from "@refract-chat/sdk";

// first: Android may start the app only to hand this a push or a notification's reply
import "./src/lib/pushBackground";

// before any screen draws a gesture
import "react-native-gesture-handler";

import App from "./App";

// WebRTC and the browser APIs livekit-client expects, before anything uses them
registerGlobals();

// Every request says it is the mobile app. The instance tells a call so, and
// the people in it hear this phone at the volume they keep for someone's
// mobile, apart from their desktop's.
api.setClientKind(ClientKind.MOBILE);

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
