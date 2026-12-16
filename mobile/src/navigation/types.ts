import type { NavigatorScreenParams } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { ImageURISource } from "react-native";
import type { IMedia } from "@refract-chat/sdk";

export type TabParamList = {
  // all joined servers and their unread activity
  Home: undefined;
  // the server you have open; others are a tap away in its header
  Server: undefined;
  // direct messages and group chats, as the web dock's Friends
  Friends: undefined;
  // your account, theme and the app, as the web's Settings
  Settings: undefined;
};

export type RootStackParamList = {
  // first run, before any instance is chosen
  Instance: undefined;
  Login: undefined;
  // the same screen, opened from sign-in to switch instance
  ChangeInstance: undefined;
  Main: NavigatorScreenParams<TabParamList> | undefined;
  // `jumpTo` scrolls to a message on arrival, e.g. one picked from the pins
  Channel: { channelId: number; serverId: number | null; jumpTo?: number };
  ChannelInfo: { channelId: number; serverId: number | null };
  // `join` asks to join on arrival; just opening the stage only looks
  VoiceStage: { channelId: number; serverId?: number | null; join?: boolean };
  ImageViewer: { source: ImageURISource; title?: string };
  VideoPlayer: { media: IMedia };
  // where something shared from another app goes (lib/incomingShare)
  ShareTarget: undefined;
  // this phone's own settings, its notifications, the app's version and its updates, from the Settings tab
  DeviceSettings: undefined;
  ProfileSettings: undefined;
  ServerSettings: { serverId: number };
  // friends to invite, someone to add by ID or username, and an invite link to share
  InvitePeople: { serverId: number };
  // A server's events: cards to swipe through, or its month calendar. `eventId`
  // opens on that event's card; `day` ("YYYY-MM-DD", when it starts) saves looking
  // it up, and a new `focus` asks again for an event already shown once.
  Calendar: { serverId: number; eventId?: number; day?: string; focus?: number };
  // a new event, starting on `date` ("YYYY-MM-DD") if given, or `eventId` to change one
  CalendarEventForm: { serverId: number; eventId?: number; date?: string };
  ChannelSettings: { serverId: number; channelId: number };
  NotificationSettings: undefined;
  // the emoji packs in the picker: which, and in what order
  EmojiSettings: undefined;
  // what the phone keeps between launches, how long, and removing it
  StorageSettings: undefined;
  About: undefined;
  Licences: undefined;
  Updates: undefined;
};

export type RootNavigation = NativeStackNavigationProp<RootStackParamList>;
