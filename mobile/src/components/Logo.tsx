import React from "react";
import { Image } from "react-native";

// brand/standard/icon-512.png from the web app, with its transparent margin
const CRYSTAL = require("../../assets/logo.png");

/** The Refract crystal, as the web shows it in its header, on its sign-in pages and on the call stage. */
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <Image source={CRYSTAL} resizeMode="contain" style={{ width: size, height: size }} accessibilityLabel="Refract" />
  );
}
