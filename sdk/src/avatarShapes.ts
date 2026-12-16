import type { IAvatarShape } from "./types/index.js";

/**
 * Picture shapes as SVG paths in a 100x100 box, for drawing a shape rather
 * than masking with it - the web crop dialog's outline, and the mobile app's
 * avatar clip.
 *
 * The squircle and hexagon must match the masks in frontend/src/styles/profile.css,
 * which cannot import them; frontend/tests/unit/avatarShapes.test.ts checks they still do.
 */
export const AVATAR_SHAPE_PATHS: Record<IAvatarShape, string> = {
  circle: "M0 50 A50 50 0 1 0 100 50 A50 50 0 1 0 0 50 Z",
  square: "M0 0 H100 V100 H0 Z",
  squircle:
    "M100 50 L99.9 68.8 L99.7 74.8 L99.3 79.1 L98.8 82.6 L98.1 85.4 L97.2 87.9 L96.2 90 L94.9 91.9 L93.5 93.5 L91.9 94.9 L90 96.2 L87.9 97.2 L85.4 98.1 L82.6 98.8 L79.1 99.3 L74.8 99.7 L68.8 99.9 L50 100 L31.2 99.9 L25.2 99.7 L20.9 99.3 L17.4 98.8 L14.6 98.1 L12.1 97.2 L10 96.2 L8.1 94.9 L6.5 93.5 L5.1 91.9 L3.8 90 L2.8 87.9 L1.9 85.4 L1.2 82.6 L0.7 79.1 L0.3 74.8 L0.1 68.8 L0 50 L0.1 31.2 L0.3 25.2 L0.7 20.9 L1.2 17.4 L1.9 14.6 L2.8 12.1 L3.8 10 L5.1 8.1 L6.5 6.5 L8.1 5.1 L10 3.8 L12.1 2.8 L14.6 1.9 L17.4 1.2 L20.9 0.7 L25.2 0.3 L31.2 0.1 L50 0 L68.8 0.1 L74.8 0.3 L79.1 0.7 L82.6 1.2 L85.4 1.9 L87.9 2.8 L90 3.8 L91.9 5.1 L93.5 6.5 L94.9 8.1 L96.2 10 L97.2 12.1 L98.1 14.6 L98.8 17.4 L99.3 20.9 L99.7 25.2 L99.9 31.2 Z",
  hexagon:
    "M58.05,4.02 L91.95,20.98 Q100,25 100,34 L100,66 Q100,75 91.95,79.02 L58.05,95.98 Q50,100 41.95,95.98 L8.05,79.02 Q0,75 0,66 L0,34 Q0,25 8.05,20.98 L41.95,4.02 Q50,0 58.05,4.02 Z",
};
