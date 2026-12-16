/**
 * Activities: web apps a call opens together, such as a game or a shared
 * board. Each is a page an instance admin adds: one packaged with Refract and
 * served by the instance, or one hosted anywhere over https - typically its
 * own git repository. A call runs one at a time; everyone in the call can
 * join it, and the page runs in a sandboxed frame that talks to Refract
 * through the protocol in `activity.ts`.
 */

/** the most activities an instance can register */
export const MAX_ACTIVITIES = 50;
export const MAX_ACTIVITY_NAME_LENGTH = 48;
export const MAX_ACTIVITY_DESCRIPTION_LENGTH = 300;
export const MAX_ACTIVITY_URL_LENGTH = 2048;
/** the largest message an activity can send to the others, as JSON */
export const MAX_ACTIVITY_MESSAGE_BYTES = 16 * 1024;
/** how many messages one person's activity may send each second, on average */
export const ACTIVITY_MESSAGES_PER_SECOND = 20;

/** an activity in the instance's catalog */
export interface IActivity {
  id: number;
  name: string;
  /** the page the frame loads: https, on an origin other than the instance's */
  url: string;
  description: string | null;
  /**
   * how many times an admin has refreshed it, after its page changed: once it
   * has been, the page loads at an address of its own for each refresh, so no
   * cache hands out the old one (activityPageUrl). Optional for older servers.
   */
  revision?: number;
  createdAt: string;
  updatedAt: string;
}

/** what an admin gives when adding or changing an activity */
export interface IActivityInput {
  name: string;
  url: string;
  description?: string | null;
}

/** an activity open in a call */
export interface IActivitySession {
  /** new each time an activity starts, so a late message from an old one is not taken for the new */
  id: string;
  channelId: number;
  activity: IActivity;
  startedBy: number;
  /** epoch milliseconds */
  startedAt: number;
  /** who has it open, in the order they joined */
  participantIds: number[];
  /**
   * The instance whose call this is, when it is another's: a voice channel of
   * a server held there. The activity is from that instance's catalog, and
   * its page, where it is packaged with Refract, is on that instance's site.
   */
  instance?: string;
  /**
   * With `instance`: the id each participant is known by to the activity's
   * page. User ids are each instance's own, but every copy of a page must
   * agree who is who (what one sends about a person, the others read), so
   * pages are given the ids of the instance whose call it is.
   */
  pageIds?: Record<number, number>;
}

export interface IActivitiesResponse {
  success: boolean;
  activities: IActivity[];
}

/** an activity packaged with Refract, served by the instance itself, for an admin to install */
export interface IPackagedActivity {
  /** its folder: it is served at /activities/<id>/ */
  id: string;
  name: string;
  description: string | null;
  /** the address to install it with: the catalog has it when one of its entries has this url */
  url: string;
}

export interface IPackagedActivitiesResponse {
  success: boolean;
  activities: IPackagedActivity[];
}

export interface IActivityResponse {
  success: boolean;
  activity: IActivity;
}

export interface IActivitySessionResponse {
  success: boolean;
  /** null when nothing is open in the call */
  session: IActivitySession | null;
}

/** a call's activity started, changed who has it open, or ended (null); sent to everyone who can see the channel */
export type ActivitySessionUpdatedEvent = {
  channelId: number;
  session: IActivitySession | null;
};

/** client to server: something an activity wants the others in it to have */
export type ActivitySendPayload = {
  channelId: number;
  sessionId: string;
  data: unknown;
  /** only these people; everyone else in the activity when left out */
  to?: number[];
};

/** server to client: what someone's copy of the activity sent */
export type ActivityMessageEvent = {
  channelId: number;
  sessionId: string;
  fromUserId: number;
  /** in a call on another instance: who sent it, as the page knows them (IActivitySession.pageIds) */
  fromPageId?: number;
  data: unknown;
};

/** an instance's catalog, as a call in one channel opens from it */
export interface IChannelActivitiesResponse extends IActivitiesResponse {
  /** the instance whose catalog it is, when the channel is another's */
  instance?: string;
}
