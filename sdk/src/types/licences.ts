/**
 * The third-party code a build ships and each licence's text, as written by
 * `scripts/third-party-notices.mjs`. The web and desktop apps serve it as
 * `licenses/third-party.json` (and the desktop app adds `licenses/desktop.json`);
 * the mobile app bundles its own.
 */
export interface IThirdPartyNotices {
  packages: IThirdPartyPackage[];
  /** each distinct licence text once; packages refer to them by index */
  texts: string[];
}

export interface IThirdPartyPackage {
  name: string;
  /** empty for components that have no npm version, such as a font or a bundled C library */
  version: string;
  /** an SPDX expression, or a plain description */
  license: string;
  url: string | null;
  author: string | null;
  /** index into `texts`; null when the package ships no licence file of its own */
  text: number | null;
}
