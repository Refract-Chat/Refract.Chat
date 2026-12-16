/**
 * Column lists for loading users and their pictures.
 *
 * Queries that name their columns used to spell these out one by one, so a
 * field added to the public user shape had to be found and added in each. The
 * lists here are what `UserService.transformToMinimal` and friends read.
 */

/** the media columns `transformMediaObject` needs */
export const MEDIA_ATTRIBUTES = [
  "id",
  "guid",
  "mediaType",
  "mediaSize",
  "extension",
  "storageUrl",
  "createdAt",
  "updatedAt",
];

/** what anyone may see of a user: IUserSimple */
export const USER_PUBLIC_ATTRIBUTES = [
  "id",
  "guid",
  "username",
  "displayName",
  "isBot",
  "avatarShape",
  "turbo",
  "icon",
  "banner",
  "createdAt",
  "updatedAt",
];

/** a user with their presence: IUserFull */
export const USER_STANDARD_ATTRIBUTES = [...USER_PUBLIC_ATTRIBUTES, "activeStatus", "statusMessage", "statusEmoji"];

/** enough to draw someone next to a message: name, shape and picture */
export const USER_AUTHOR_ATTRIBUTES = [
  "id",
  "guid",
  "username",
  "displayName",
  "isBot",
  "avatarShape",
  "turbo",
  "icon",
];

/**
 * The same, plus which instance someone is from, for responses that pass the
 * user through applyFederationFields (server members, message authors) so a
 * person from elsewhere is marked with their `instance`.
 */
export const USER_STANDARD_FEDERATED_ATTRIBUTES = [...USER_STANDARD_ATTRIBUTES, "instanceId"];
export const USER_AUTHOR_FEDERATED_ATTRIBUTES = [...USER_AUTHOR_ATTRIBUTES, "instanceId"];

/** includes for a user's avatar and banner, as `transformMediaObject` expects them */
export function userMediaIncludes(Media: any) {
  return [
    { model: Media, as: "iconMedia", attributes: MEDIA_ATTRIBUTES },
    { model: Media, as: "bannerMedia", attributes: MEDIA_ATTRIBUTES },
  ];
}
