"use strict";
require("tsx/cjs");

const { generateGuid, hashPassword } = require("../src/lib/utils");
const { INSTANCE_DOMAIN } = require("../src/lib/const");
const { STANDARD_ROLES } = require("../src/lib/standardRoles");
const { combineChannelPermissions, serializePermissions } = require("@refract-chat/sdk");
const { faker } = require("@faker-js/faker");

// Stable identities let undo distinguish this fixture from unrelated records.
const demoGuid = (type, id) => `${type}:${INSTANCE_DOMAIN}:de000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const userNames = ["admin", "alice", "bob", "dave", "eve", "charlie"];
const serverIds = [1, 2];
const channelIds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 18, 19, 20, 21];

const profileOne = `
  /* ============================================================
    GLITCH ASCENSION — corrupted-signal profile theme
    Chromatic aberration, scanlines, static flicker, RGB-split
    title, and a "signal-loss" avatar that periodically breaks up.
    ============================================================ */

  .profile {
    --gl-cyan: #35f0ff;
    --gl-mag: #ff2ea6;
    --gl-gold: #ffd23f;
    --profile-text: #eaf8ff;
    --profile-muted: #9fd6e6;
    --profile-faint: #6c93a0;
    --profile-ring-color: #04070c;
    --profile-section-background: #090d14e8;
    --profile-section-border: #35f0ff33;

    position: relative;
    isolation: isolate;
    overflow: hidden;
    color: var(--profile-text);
    border: 1px solid #35f0ff40;
    border-radius: 10px;
    background:
      radial-gradient(ellipse at 15% 10%, #ff2ea61f, transparent 45%),
      radial-gradient(ellipse at 90% 85%, #35f0ff22, transparent 50%),
      linear-gradient(165deg, #05070c 0%, #0a0e16 55%, #060509 100%);
    box-shadow: inset 0 0 0 1px #0ff3, inset 0 0 40px #0ff1;
  }

  /* Scanlines over the whole card */
  .profile::before {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 3;
    pointer-events: none;
    background: repeating-linear-gradient(
      0deg,
      transparent 0 2px,
      #00000055 3px 4px
    );
    mix-blend-mode: overlay;
    opacity: .5;
  }

  /* Drifting static / noise grain */
  .profile::after {
    content: "";
    position: absolute;
    inset: -20%;
    z-index: 0;
    pointer-events: none;
    opacity: .06;
    background:
      radial-gradient(circle, #fff 0 .6px, transparent 1px) 0 0 / 3px 3px,
      radial-gradient(circle, #fff 0 .6px, transparent 1px) 1.5px 1.5px / 5px 5px;
    animation: gl-static 0.6s steps(2, end) infinite;
  }

  /* Small corrupted-signal boxes, popping in and out at scattered spots */
  .profile-header::before,
  .profile-header::after,
  .profile-body::before,
  .profile-body::after {
    content: "";
    position: absolute;
    z-index: 2;
    pointer-events: none;
    opacity: 0;
    mix-blend-mode: screen;
  }
  .profile-header::before {
    top: 20%;
    left: 10%;
    width: 42px;
    height: 11px;
    background: var(--gl-cyan);
    animation: gl-box-flash 6.4s steps(1, end) infinite;
  }
  .profile-header::after {
    top: 60%;
    right: 12%;
    width: 28px;
    height: 16px;
    background: var(--gl-mag);
    animation: gl-box-flash 7.9s steps(1, end) infinite;
    animation-delay: -2.6s;
  }
  .profile-body::before {
    top: 8%;
    left: 58%;
    width: 50px;
    height: 9px;
    background: var(--gl-gold);
    animation: gl-box-flash 8.7s steps(1, end) infinite;
    animation-delay: -4.3s;
  }
  .profile-body::after {
    top: 42%;
    left: 18%;
    width: 22px;
    height: 22px;
    background: var(--gl-cyan);
    animation: gl-box-flash 7.2s steps(1, end) infinite;
    animation-delay: -1.1s;
  }

  .profile-header,
  .profile-body {
    position: relative;
    z-index: 1;
  }

  /* ----------------------------- BANNER ----------------------------- */
  .profile-banner {
    position: relative;
    overflow: hidden;
    background-image:
      linear-gradient(180deg, transparent 40%, #04060b 100%),
      var(--profile-banner-image, linear-gradient(135deg, #0a1622, #1a0a22));
    background-position: center;
    background-size: cover;
    filter: contrast(1.12) saturate(1.1);
    border-bottom: 1px solid #35f0ff55;
  }

  /* RGB-split ghost layers of the banner, flickering apart */
  .profile-banner::before,
  .profile-banner::after {
    content: "";
    position: absolute;
    inset: 0;
    background-image: var(--profile-banner-image, none);
    background-position: center;
    background-size: cover;
    mix-blend-mode: screen;
    pointer-events: none;
    opacity: 0;
  }
  .profile-banner::before {
    background-color: var(--gl-cyan);
    background-blend-mode: screen;
    animation: gl-split-cyan 9s steps(1, end) infinite;
  }
  .profile-banner::after {
    background-color: var(--gl-mag);
    background-blend-mode: screen;
    animation: gl-split-mag 9s steps(1, end) infinite;
  }

  /* ----------------------------- AVATAR ----------------------------- */
  .profile-avatar {
    position: relative;
    z-index: 4;
    isolation: isolate;
    animation: gl-avatar-glitch 6s steps(1, end) infinite;
  }

  .profile-avatar-ring {
    background: conic-gradient(
      from 0deg,
      var(--gl-cyan),
      #0a1622 25%,
      var(--gl-mag) 50%,
      #0a1622 75%,
      var(--gl-cyan)
    );
    box-shadow: 0 0 10px #35f0ff88, 0 0 20px #ff2ea655;
    animation: gl-ring-spin 4s linear infinite;
  }

  .profile-avatar-image {
    filter: contrast(1.1) saturate(1.1);
  }

  /* Cyan/magenta ghost slices torn off the avatar image */
  .profile-avatar::before,
  .profile-avatar::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 2;
    pointer-events: none;
    border-radius: inherit;
    background-image: var(--profile-avatar-image);
    background-position: center;
    background-size: cover;
    opacity: 0;
    mix-blend-mode: screen;
  }
  .profile-avatar::before {
    background-color: var(--gl-cyan);
    background-blend-mode: screen;
    clip-path: inset(10% 0 55% 0);
    animation: gl-tear-cyan 6s steps(1, end) infinite;
  }
  .profile-avatar::after {
    background-color: var(--gl-mag);
    background-blend-mode: screen;
    clip-path: inset(60% 0 8% 0);
    animation: gl-tear-mag 6s steps(1, end) infinite;
  }

  .profile-status-dot {
    border-color: #04070c;
    box-shadow: 0 0 0 1px #35f0ff88, 0 0 8px currentColor;
  }

  .profile-status-bubble {
    color: #eafaff;
    background: #0a0e16d9;
    border: 1px solid #35f0ff40;
    border-radius: 3px;
    box-shadow: inset 0 0 10px #0ff1;
  }

  /* ----------------------------- IDENTITY ----------------------------- */
  .profile-display-name {
    position: relative;
    display: inline-block;
    width: fit-content;
    color: #f2fdff;
    font-weight: 800;
    letter-spacing: .03em;
    text-shadow:
      1px 0 var(--gl-cyan),
      -1px 0 var(--gl-mag),
      0 0 14px #35f0ff55;
    animation: gl-title-jitter 4s steps(1, end) infinite;
  }

  .profile-handle {
    color: var(--gl-cyan);
    font-family: ui-monospace, Consolas, monospace;
    font-size: 11px;
    letter-spacing: .06em;
    text-shadow: 0 0 6px #35f0ff44;
  }
  .profile-handle::before {
    content: "»_";
    color: var(--gl-mag);
  }

  /* ----------------------------- SECTIONS ----------------------------- */
  .profile-section {
    position: relative;
    padding: 12px 13px;
    border: 1px solid var(--profile-section-border);
    border-left: 2px solid var(--gl-cyan);
    border-radius: 2px;
    background: var(--profile-section-background);
    box-shadow: inset 0 1px #35f0ff0d;
    transition: border-color .15s, transform .15s;
  }
  .profile-section::before {
    content: "";
    position: absolute;
    inset: 0;
    pointer-events: none;
    opacity: 0;
    background: linear-gradient(90deg, #35f0ff14, transparent 60%);
    animation: gl-section-glitch 7s steps(1, end) infinite;
  }
  .profile-section:hover {
    transform: translateX(2px);
    border-left-color: var(--gl-mag);
  }
  .profile-section-title {
    color: var(--gl-gold);
    font-family: ui-monospace, Consolas, monospace;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: .15em;
  }
  .profile-section-title::before {
    content: "// ";
    color: var(--gl-cyan);
  }

  .profile-bio-text { color: #dcebf2; line-height: 1.7; }
  .profile-member-since { color: var(--profile-muted); font-size: 12px; }

  .profile-badge {
    border-radius: 4px;
    background: linear-gradient(145deg, #0a1622, #150a1e);
    box-shadow: inset 0 0 0 1px #35f0ff40;
    transition: transform .2s, box-shadow .2s;
  }
  .profile-badge:hover {
    transform: translateY(-3px);
    box-shadow: inset 0 0 0 1px var(--gl-mag), 0 0 10px #ff2ea655;
  }

  .profile-tabs { border-color: #35f0ff33; }
  .profile-tab,
  .profile-mutual-link { color: var(--profile-muted); }
  .profile-tab[aria-selected="true"] {
    color: var(--gl-cyan);
    border-color: var(--gl-cyan);
    text-shadow: 0 0 8px #35f0ff66;
  }
  .profile-tab:hover,
  .profile-mutual-link:hover { color: var(--gl-mag); }

  .profile a { color: var(--gl-cyan); text-underline-offset: 3px; }
  .profile :focus-visible { outline: 2px solid var(--gl-mag); outline-offset: 2px; }
  .profile ::selection { color: #04070c; background: var(--gl-cyan); }

  /* Hover = signal spike */
  @media (hover: hover) {
    .profile:hover .profile-header::before,
    .profile:hover .profile-header::after,
    .profile:hover .profile-body::before,
    .profile:hover .profile-body::after { animation-duration: 2.2s; }
    .profile:hover .profile-avatar { animation-duration: 2.4s; }
    .profile:hover .profile-display-name { animation-duration: 2s; }
  }

  /* ----------------------------- KEYFRAMES ----------------------------- */
  @keyframes gl-static {
    0% { transform: translate(0,0); }
    50% { transform: translate(-1px,1px); }
    100% { transform: translate(1px,-1px); }
  }

  @keyframes gl-box-flash {
    0%, 85%, 100% { opacity: 0; }
    86% { opacity: .6; }
    87% { opacity: .15; }
    88% { opacity: .45; }
    89% { opacity: 0; }
  }

  @keyframes gl-split-cyan {
    0%, 85%, 100% { opacity: 0; transform: translate(0,0); }
    86% { opacity: .5; transform: translate(-4px, 0); }
    89% { opacity: .3; transform: translate(-2px, 1px); }
    91% { opacity: 0; }
  }

  @keyframes gl-split-mag {
    0%, 85%, 100% { opacity: 0; transform: translate(0,0); }
    86% { opacity: .5; transform: translate(4px, 0); }
    89% { opacity: .3; transform: translate(2px, -1px); }
    91% { opacity: 0; }
  }

  @keyframes gl-tear-cyan {
    0%, 80%, 100% { opacity: 0; transform: translate(0,0); }
    81% { opacity: .65; transform: translate(-5px, 0); }
    84% { opacity: .35; transform: translate(-2px, 1px); }
    87% { opacity: 0; }
  }

  @keyframes gl-tear-mag {
    0%, 80%, 100% { opacity: 0; transform: translate(0,0); }
    81% { opacity: .65; transform: translate(5px, 0); }
    84% { opacity: .35; transform: translate(2px, -1px); }
    87% { opacity: 0; }
  }

  @keyframes gl-avatar-glitch {
    0%, 90%, 100% { transform: translate(0,0); }
    91% { transform: translate(-2px, 1px); }
    93% { transform: translate(2px, -1px); }
    95% { transform: translate(-1px, 0); }
  }

  @keyframes gl-ring-spin {
    to { transform: rotate(360deg); }
  }

  @keyframes gl-title-jitter {
    0%, 94%, 100% { transform: translate(0,0); text-shadow: 1px 0 var(--gl-cyan), -1px 0 var(--gl-mag), 0 0 14px #35f0ff55; }
    95% { transform: translate(-1px,0); text-shadow: 3px 0 var(--gl-cyan), -3px 0 var(--gl-mag), 0 0 18px #35f0ff88; }
    96% { transform: translate(1px,0); }
    97% { transform: translate(0,-1px); text-shadow: -2px 0 var(--gl-cyan), 2px 0 var(--gl-mag), 0 0 18px #35f0ff88; }
  }

  @keyframes gl-section-glitch {
    0%, 95%, 100% { opacity: 0; }
    96% { opacity: .5; }
    97% { opacity: .1; }
    98% { opacity: .4; }
  }

  @media (prefers-reduced-motion: reduce) {
    .profile, .profile *, .profile::before, .profile::after,
    .profile *::before, .profile *::after {
      animation: none !important;
      transition: none !important;
    }
  }
`;

const profileTwo = `
  /* SUPER SAIYAN // LIMIT BREAKER */
  .profile {
    --ss-gold: #ffe45b;
    --ss-fire: #ff7b18;
    --ss-blue: #69edff;
    --profile-text: #fff5d8;
    --profile-muted: #d9c49f;
    --profile-faint: #b9a47f;
    --profile-ring-color: #241207;
    --profile-section-background: #251709;
    --profile-section-border: #ffce4545;
    --profile-gap: 17px;
    position: relative;
    isolation: isolate;
    overflow: hidden;
    color: var(--profile-text);
    border: 1px solid #ffdd65;
    border-radius: 15px;
    background:
      radial-gradient(ellipse at 18% 15%, #ff9d003d, transparent 48%),
      radial-gradient(ellipse at 100% 80%, #07465766, transparent 50%),
      linear-gradient(155deg, #1e1008, #090b12 58%, #171006);
    box-shadow: inset 0 0 0 3px #ffba1715, inset 0 0 38px #ff95002b;
    animation: ss-reactor 3s ease-in-out infinite;
  }
  .profile[data-surface="card"] { --profile-banner-height: 145px; }
  .profile[data-surface="panel"] { --profile-banner-height: 165px; }
  .profile[data-surface="full"] { --profile-banner-height: 210px; }

  /* Rising sparks and speed lines behind the content */
  .profile::before,
  .profile::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 0;
    pointer-events: none;
  }
  .profile::before {
    background:
      repeating-linear-gradient(103deg, transparent 0 47px, #ffd4470b 48px, transparent 50px 98px),
      repeating-linear-gradient(77deg, transparent 0 71px, #69edff0a 72px, transparent 74px 146px);
    background-size: 200% 200%;
    animation: ss-speed 9s linear infinite;
  }
  .profile::after {
    background-image:
      radial-gradient(ellipse, #fff8b8 0 1px, #ffd327aa 1px 2px, transparent 3px),
      radial-gradient(ellipse, #ff9a2a 0 1px, transparent 2px),
      radial-gradient(ellipse, #83f3ff 0 1px, transparent 2px);
    background-size: 53px 97px, 89px 151px, 137px 211px;
    background-position: 0 0, 22px 40px, 9px 80px;
    opacity: .5;
    animation: ss-embers 5s linear infinite;
  }
  .profile-header,
  .profile-body {
    position: relative;
    z-index: 1;
  }
  .profile-header { isolation: isolate; }
  .profile-body { padding-top: 16px; }

  /* Rotating ki explosion, centred behind your avatar */
  .profile-banner {
    position: relative;
    isolation: isolate;
    overflow: hidden;
    background:
      linear-gradient(0deg, #180e08, #25100044 50%, #080b1455),
      var(--profile-banner-image, radial-gradient(ellipse at 23% 110%, #fff9ac, #ffb000 18%, #8e3207 43%, #121322 77%));
    background-position: center;
    background-size: cover;
    border-bottom: 2px solid #ffe96b;
    box-shadow: 0 4px 22px #ffaf0040;
  }
  .profile-banner::before {
    content: "";
    position: absolute;
    width: 800px;
    height: 800px;
    left: calc(var(--profile-padding) + var(--profile-avatar-size) / 2);
    top: 100%;
    pointer-events: none;
    background: repeating-conic-gradient(
      from 0deg, transparent 0deg 8deg, #ffcb2426 9deg,
      #ffe98699 12deg, #fff5a6cc 13deg, transparent 15deg 24deg
    );
    mask-image: radial-gradient(circle, #000 5%, #0009 38%, transparent 67%);
    opacity: .8;
    transform: translate(-50%, -50%);
    animation: ss-rays 24s linear infinite;
  }
  .profile-banner::after {
    content: "";
    position: absolute;
    inset: 5% 7% 2% 57%;
    pointer-events: none;
    background: linear-gradient(115deg, #fff, #89f5ff 46%, #17b5ff 75%, #fff);
    clip-path: polygon(58% 0, 28% 36%, 50% 33%, 12% 73%, 36% 66%, 17% 100%, 68% 53%, 45% 58%, 84% 19%, 59% 26%, 77% 0);
    opacity: .5;
    transform: rotate(12deg) scaleX(.28);
    animation: ss-bolt 5.4s steps(1,end) infinite;
  }

  /* Actual flame-shaped aura, outside the avatar's shape mask */
  .profile-avatar {
    isolation: isolate;
    z-index: 3;
    filter: drop-shadow(0 0 8px #ffc40099) drop-shadow(0 0 18px #ff75004d);
    animation: ss-float 3s ease-in-out infinite;
  }
  .profile-avatar::before {
    content: "";
    position: absolute;
    z-index: -1;
    width: 172%;
    height: 205%;
    left: -36%;
    bottom: -23%;
    pointer-events: none;
    transform-origin: 50% 85%;
    background:
      radial-gradient(ellipse at 50% 76%, #fffce8 0 18%, #ffef73 34%, #ffcd00 47%, #ff6a00 67%, #ff390000 82%);
    clip-path: polygon(50% 0,59% 27%,72% 8%,72% 37%,91% 22%,82% 49%,100% 39%,91% 65%,98% 62%,87% 85%,69% 97%,50% 100%,28% 96%,12% 84%,2% 62%,15% 67%,0 38%,21% 48%,11% 20%,33% 36%,30% 9%,43% 26%);
    opacity: .85;
    animation: ss-aura 1.6s ease-in-out infinite alternate;
  }
  .profile-avatar::after {
    content: "";
    position: absolute;
    z-index: 4;
    top: -49%;
    bottom: -27%;
    left: 79%;
    width: 40%;
    pointer-events: none;
    background: linear-gradient(#fff, #7cf2ff 45%, #18a9ff 70%, #fff7ad);
    clip-path: polygon(70% 0,17% 35%,51% 32%,5% 66%,39% 59%,18% 100%,91% 48%,58% 51%,100% 18%,64% 25%);
    opacity: .7;
    animation: ss-arc 3.8s steps(1,end) infinite;
  }
  .profile-avatar-ring {
    z-index: 0;
    background: conic-gradient(#fff7b8, #ffb600, #ff751a, #fff, #79efff, #ffc900, #fff7b8);
  }
  .profile-avatar-image,
  .profile-avatar-fallback {
    position: relative;
    z-index: 1;
    filter: saturate(1.18) contrast(1.08);
    box-shadow: inset 0 0 15px #ffdc3d80;
  }
  .profile-avatar-fallback {
    color: #fff7be;
    background: linear-gradient(145deg, #9e3e04, #281509);
  }
  .profile-status-dot {
    z-index: 5;
    border-color: #241207;
    box-shadow: 0 0 0 1px #fff1a1, 0 0 9px #ffba00aa;
  }
  .profile-status-bubble {
    z-index: 5;
    color: #fff1b3;
    background: linear-gradient(135deg, #392109, #161014);
    border: 1px solid #ffce4599;
    border-radius: 3px 14px 14px 14px;
    box-shadow: 3px 3px 0 #ff840024, inset 0 0 12px #ffba0010;
  }

  /* Impact lettering + a moving power bar */
  .profile-identity { gap: 8px; }
  .profile-display-name {
    position: relative;
    width: fit-content;
    max-width: 100%;
    margin: 0 0 9px;
    padding-right: 3px;
    color: #fff3a1;
    font-family: Impact, Haettenschweiler, "Arial Narrow", sans-serif;
    font-size: 29px;
    font-style: italic;
    font-weight: 900;
    letter-spacing: .025em;
    line-height: 1.16;
    text-transform: uppercase;
    text-shadow: 2px 2px 0 #e67700, 4px 4px 0 #572207, 0 0 18px #ffc40080;
    animation: ss-impact 6s steps(1,end) infinite;
  }
  .profile[data-surface="full"] .profile-display-name { font-size: 38px; }
  .profile-display-name::after {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    bottom: -8px;
    height: 4px;
    transform: skewX(-25deg);
    background: repeating-linear-gradient(90deg, #fff4ab 0 8px, #ffad00 8px 14px, transparent 14px 18px);
    background-size: 36px 100%;
    box-shadow: 0 3px 12px #ffbd0055;
    animation: ss-charge 1.2s linear infinite;
  }
  .profile-handle {
    color: var(--ss-blue);
    font-family: ui-monospace, Consolas, monospace;
    font-size: 11px;
    letter-spacing: .07em;
    text-shadow: 0 0 9px #69edff44;
  }
  .profile-handle::before {
    content: ">>";
    color: var(--ss-gold);
    font-weight: 900;
  }

  /* Battle armour panels */
  .profile-section {
    position: relative;
    padding: 12px 13px;
    border: 1px solid #ffcc3d3d;
    border-left: 3px solid #ffc729;
    border-radius: 2px 13px 3px 13px;
    background: linear-gradient(115deg, #ffb9000e, #071b2440), #17110ded;
    box-shadow: 4px 4px 0 #ff95000b, inset 0 1px #fff5ae09;
    transition: border-color .2s, box-shadow .2s, transform .2s;
  }
  .profile-section::before {
    content: "";
    position: absolute;
    top: -1px;
    left: 9%;
    width: 35%;
    height: 1px;
    background: linear-gradient(90deg, transparent, #fff0a3, #69edff, transparent);
    box-shadow: 0 0 7px #ffcc4499;
    pointer-events: none;
    animation: ss-edge 3.4s ease-in-out infinite alternate;
  }
  .profile-section:hover {
    transform: translateX(2px);
    border-color: #ffe05ba6;
    box-shadow: -3px 0 17px #ffbb0022, 4px 4px 0 #69edff12;
  }
  .profile-section-title {
    color: #ffde65;
    font-family: ui-monospace, Consolas, monospace;
    font-size: 10px;
    font-weight: 800;
    letter-spacing: .16em;
  }
  .profile-section-title::before {
    content: "// ";
    color: var(--ss-blue);
  }
  .profile-bio-text { color: #f4e5cd; line-height: 1.7; }
  .profile-member-since-dates { color: #dfccab; font-size: 12px; }
  .profile-role {
    border-color: #ffce4545;
    border-radius: 3px;
    background: #ffba0010;
    box-shadow: inset 0 -2px #ffb30020;
  }
  .profile-badges { gap: 8px; }
  .profile-badge {
    border-radius: 50%;
    background: radial-gradient(circle at 30% 23%, #ffd36b88, #c46a0b44 48%, #55230588);
    box-shadow: inset 0 0 0 1px #ffce4580, 0 0 9px #ffb00026;
    transition: transform .25s, box-shadow .25s;
  }
  .profile-badge:hover {
    transform: translateY(-5px) rotate(-12deg) scale(1.2);
    box-shadow: inset 0 0 0 1px #fff3a2, 0 0 18px #ffb00088;
  }
  .profile-tabs-section {
    padding: 0;
    border: 0;
    background: none;
    box-shadow: none;
  }
  .profile-tabs-section::before { display: none; }
  .profile-tabs-section:hover { transform: none; box-shadow: none; }
  .profile-tab-panel { display: grid; gap: 14px; padding-top: 12px; }
  .profile-tabs { gap: 13px; border-color: #ffd33f40; }
  .profile-tab,
  .profile-mutual-link { color: #d9c49f; }
  .profile-tab[aria-selected="true"] {
    color: #ffe57b;
    border-color: #ffe57b;
    text-shadow: 0 0 12px #ffb00080;
    box-shadow: 0 5px 12px -7px #ffb000;
  }
  .profile-tab:hover,
  .profile-mutual-link:hover { color: var(--ss-blue); }
  .profile-mutual-item:hover { background: #ffca1714; }
  .profile a { color: var(--ss-blue); text-underline-offset: 3px; }
  .profile :focus-visible { outline: 2px solid var(--ss-blue); outline-offset: 3px; }
  .profile ::selection { color: #1c0d03; background: #ffe45b; }

  /* Hover = overdrive */
  @media (hover: hover) {
    .profile:hover .profile-avatar::before { animation-duration: .65s; }
    .profile:hover .profile-banner::before { animation-duration: 9s; }
    .profile:hover .profile-display-name { animation: ss-overdrive .65s steps(1,end) 2; }
    .profile:hover .profile-display-name::after { animation-duration: .45s; }
  }

  @keyframes ss-reactor {
    0%,100% { box-shadow: inset 0 0 0 3px #ffba1715, inset 0 0 30px #ff950029; }
    50% { box-shadow: inset 0 0 0 3px #ffba172b, inset 0 0 48px #ff950045; }
  }
  @keyframes ss-speed {
    to { background-position: 98px -196px, -146px -292px; }
  }
  @keyframes ss-embers {
    to { background-position: 53px -194px, -67px -262px, 146px -342px; }
  }
  @keyframes ss-rays {
    from { transform: translate(-50%, -50%) rotate(0deg); }
    to { transform: translate(-50%, -50%) rotate(360deg); }
  }
  @keyframes ss-aura {
    0% { transform: scale(.96, .93) skewX(-3deg); opacity: .72; }
    35% { transform: scale(1.05, 1.04) skewX(2deg); opacity: .9; }
    70% { transform: scale(.98, 1.09) skewX(-1deg); opacity: .8; }
    100% { transform: scale(1.08, 1.02) skewX(3deg); opacity: .95; }
  }
  @keyframes ss-float {
    0%,100% { transform: translateY(0); }
    50% { transform: translateY(-4px); }
  }
  @keyframes ss-bolt {
    0%,76%,100% { opacity: .35; transform: rotate(12deg) scaleX(.28); }
    77% { opacity: .9; transform: translateX(-8px) rotate(5deg) scaleX(.42); }
    82% { opacity: .65; transform: translateX(4px) rotate(18deg) scaleX(.25); }
    87% { opacity: .85; transform: rotate(8deg) scaleX(.36); }
    93% { opacity: .4; transform: rotate(12deg) scaleX(.28); }
  }
  @keyframes ss-arc {
    0%,100% { opacity: .55; transform: rotate(-8deg) scaleX(.65); }
    40% { opacity: .85; transform: translateY(-4px) rotate(9deg) scaleX(.8); }
    49% { opacity: .5; transform: rotate(-4deg) scaleX(.6); }
    72% { opacity: .9; transform: translateX(3px) rotate(4deg) scaleX(.8); }
    81% { opacity: .6; transform: rotate(-8deg) scaleX(.65); }
  }
  @keyframes ss-charge {
    to { background-position: 36px 0; }
  }
  @keyframes ss-edge {
    to { transform: translateX(130%); opacity: .4; }
  }
  @keyframes ss-impact {
    0%,82%,94%,100% {
      transform: translate(0) skewX(0);
      text-shadow: 2px 2px 0 #e67700, 4px 4px 0 #572207, 0 0 18px #ffc40080;
    }
    83% {
      transform: translate(-2px,1px) skewX(-6deg);
      text-shadow: 5px 0 #ff8b16, -3px 0 #69edff, 0 0 26px #ffc400;
    }
    87% {
      transform: translate(2px,-1px) skewX(4deg);
      text-shadow: -4px 1px #ff8b16, 4px -1px #69edff, 0 0 26px #ffc400;
    }
    91% {
      transform: translate(-1px,0);
      text-shadow: 3px 0 #ff8b16, -2px 0 #69edff, 0 0 18px #ffc400;
    }
  }
  @keyframes ss-overdrive {
    0%,100% { transform: translate(0); }
    25% { transform: translate(-3px,1px) skewX(-5deg); text-shadow: 5px 0 #ff951b, -4px 0 #69edff; }
    50% { transform: translate(3px,-1px) skewX(5deg); text-shadow: -4px 0 #ff951b, 4px 0 #69edff; }
    75% { transform: translate(-1px,1px); }
  }
  @media (prefers-reduced-motion: reduce) {
    .profile, .profile *, .profile::before, .profile::after,
    .profile *::before, .profile *::after {
      animation: none !important;
      transition: none !important;
    }
  }
  /* SSJ2 LIGHTNING - append after the Super Saiyan theme */
  .profile {
    --ss-wire: linear-gradient(to bottom right, #0000 calc(50% - 1.2px), #efffff 50%, #0000 calc(50% + 1.2px));
    --ss-fork: linear-gradient(to bottom left, #0000 calc(50% - 1px), #cfffff 50%, #0000 calc(50% + 1px));
    --ss-bolt-lines:
      var(--ss-wire) 30px 0/50px 45px,
      var(--ss-wire) 30px 34px/32px 11px,
      var(--ss-wire) 15px 34px/47px 62px,
      var(--ss-wire) 15px 80px/33px 16px,
      var(--ss-wire) 28px 80px/20px 61px,
      var(--ss-wire) 5px 141px/23px 39px,
      var(--ss-fork) 48px 52px/36px 30px,
      var(--ss-wire) 70px 82px/14px 22px,
      var(--ss-fork) 70px 104px/26px 21px;
  }
  .profile-banner::after,
  .profile-avatar::after,
  .profile-header::before,
  .profile-header::after {
    content: "";
    position: absolute;
    inset: auto;
    width: 100px;
    height: 180px;
    pointer-events: none;
    clip-path: none;
    background: var(--ss-bolt-lines);
    background-repeat: no-repeat;
    filter: drop-shadow(0 0 1px #25ddff) drop-shadow(0 0 4px #008cff);
    opacity: .85;
    transform: none;
    transform-origin: center;
    animation: ss-crackle 1.73s steps(1,end) infinite;
  }
  .profile-banner::after {
    top: -14px;
    right: 5%;
    scale: 1.05;
  }
  .profile-avatar::after {
    top: -85px;
    left: 57%;
    scale: .7 .85;
    animation-duration: 1.19s;
    animation-delay: -.43s;
  }
  .profile-header::before {
    z-index: 2;
    top: -30px;
    left: 33%;
    scale: -.65 .8;
    animation-duration: 1.47s;
    animation-delay: -.91s;
  }
  .profile-header::after {
    z-index: 2;
    top: -28px;
    left: -19px;
    scale: -.7 1.1;
    animation-duration: 2.11s;
    animation-delay: -1.37s;
  }
  @keyframes ss-crackle {
    0%,100% {
      transform: translate(0,0) rotate(-7deg) skewX(-8deg);
      opacity: .8;
    }
    13% {
      transform: translate(16px,-13px) rotate(13deg) skewX(11deg);
      opacity: 1;
    }
    29% {
      transform: translate(-8px,9px) rotate(-16deg) scaleX(.7);
      opacity: .65;
    }
    41% {
      transform: translate(21px,-5px) rotate(8deg) skewX(-15deg);
      opacity: .95;
    }
    58% {
      transform: translate(-13px,-18px) rotate(-11deg) scaleX(1.2);
      opacity: .75;
    }
    76% {
      transform: translate(8px,14px) rotate(17deg) skewX(13deg);
      opacity: 1;
    }
    89% {
      transform: translate(-5px,-7px) rotate(-3deg) scaleX(.8);
      opacity: .7;
    }
  }
`;

module.exports = {
  async up(queryInterface, Sequelize) {
    const q = (name) => queryInterface.quoteIdentifier(name);
    await queryInterface.sequelize.transaction(async (transaction) => {
      const select = (sql) => queryInterface.sequelize.query(sql, { type: Sequelize.QueryTypes.SELECT, transaction });
      // These fixtures use fixed numeric IDs. Never overwrite an existing instance.
      for (const table of ["Users", "Servers", "Channels"]) {
        const [row] = await select(`SELECT COUNT(*) AS count FROM ${q(table)}`);
        if (Number(row.count) > 0) {
          console.log("Database already contains data; skipping demo seed.");
          return;
        }
      }

      const timestamp = new Date();
      const stamp = (rows) => rows.map((row) => ({ createdAt: timestamp, updatedAt: timestamp, ...row }));
      const insert = async (table, rows) => {
        // Keep the large scrolling fixtures below database statement/packet limits.
        for (let offset = 0; offset < rows.length; offset += 500) {
          await queryInterface.bulkInsert(table, stamp(rows.slice(offset, offset + 500)), { transaction });
        }
      };

      await insert(
        "Users",
        userNames.map((username, index) => ({
          id: index + 1,
          guid: demoGuid("user", index + 1),
          username,
          instanceRole: username === "admin" ? "ADMIN" : username === "eve" ? "MOD" : "USER",
          preferences: JSON.stringify({ theme: username === "charlie" ? "light" : "dark", notifications: true }),
          activeStatus: "offline",
        })),
      );

      await insert(
        "UserProfiles",
        [1, 2].map((userId, index) => ({
          // id: index + 1,
          // guid: demoGuid("user", index + 1),
          // username,
          userId: userId,

          customCss: userId == 1 ? profileOne : profileTwo,
          // instanceRole: username === "admin" ? "ADMIN" : username === "eve" ? "MOD" : "USER",
          // preferences: JSON.stringify({ theme: username === "charlie" ? "light" : "dark", notifications: true }),
          // activeStatus: "offline",
        })),
      );

      // hashPassword is asynchronous. Resolve every hash before bulkInsert.
      await insert(
        "UserAuthMethods",
        await Promise.all(
          userNames.map(async (username, index) => ({
            userId: index + 1,
            method: "email",
            methodIdent: `${username}@localhost`,
            methodSecret: await hashPassword("password"),
            emailVerified: username === "charlie" ? null : true,
          })),
        ),
      );

      await insert("Servers", [
        {
          id: 1,
          guid: demoGuid("server", 1),
          name: "Development Team",
          description: "Roles, private categories, and messaging examples",
          color: "#5865f2",
          createdBy: 1,
          defaultRoleId: null,
          config: JSON.stringify({ defaultChannelId: 4 }),
        },
        {
          id: 2,
          guid: demoGuid("server", 2),
          name: "Archive & Testing",
          description: "Large message histories for scrolling and pagination",
          color: "#eb459e",
          createdBy: 1,
          defaultRoleId: null,
          config: JSON.stringify({ defaultChannelId: 9 }),
        },
      ]);

      // Share the application's definitions so future permission changes also
      // reach freshly seeded servers, including the protected owner role.
      const roleIds = {};
      const roles = serverIds.flatMap((serverId) => {
        roleIds[serverId] = {};
        return STANDARD_ROLES.map((role, position) => {
          const id = (serverId - 1) * STANDARD_ROLES.length + position + 1;
          roleIds[serverId][role.systemKey] = id;
          return {
            ...role,
            id,
            guid: demoGuid("role", id),
            serverId,
            position,
            serverPermissionMask: serializePermissions(role.serverPermissionMask),
            defaultChannelPermissionMask: serializePermissions(role.defaultChannelPermissionMask),
          };
        });
      });
      await insert("ServerRoles", roles);
      for (const serverId of serverIds) {
        await queryInterface.bulkUpdate(
          "Servers",
          { defaultRoleId: roleIds[serverId].member },
          { id: serverId },
          { transaction },
        );
      }

      const memberships = [
        [1, 1, "owner"],
        [1, 2, "admin"],
        [1, 3, "member"],
        [1, 4, "guest"],
        [1, 5, "moderator"],
        [1, 6, "guest"],
        [2, 1, "owner"],
        [2, 2, "moderator"],
        [2, 3, "member"],
        [2, 5, "member"],
      ];
      await insert(
        "ServerMembers",
        memberships.map(([serverId, userId], index) => ({
          id: index + 1,
          serverId,
          userId,
          timeoutUntil: null,
        })),
      );
      await insert(
        "ServerMemberRoles",
        memberships.map(([serverId, userId, key], index) => ({
          serverId,
          userId,
          serverMemberId: index + 1,
          roleId: roleIds[serverId][key],
        })),
      );

      await insert(
        "ChannelCategories",
        [
          { id: 1, serverId: 1, name: "Staff", position: 0, isPrivate: true },
          { id: 2, serverId: 1, name: "General", position: 1, isPrivate: false },
          { id: 3, serverId: 1, name: "Voice", position: 2, isPrivate: false },
          { id: 4, serverId: 2, name: "Text", position: 0, isPrivate: false },
          { id: 5, serverId: 2, name: "Voice", position: 1, isPrivate: false },
        ].map((category) => ({ ...category, guid: demoGuid("category", category.id) })),
      );
      const staffAccess = ["owner", "admin", "moderator"].map((key) => ({
        serverId: 1,
        roleId: roleIds[1][key],
        allowPermissionMask: "0",
        denyPermissionMask: "0",
      }));
      await insert(
        "CategoryServerRoles",
        staffAccess.map((access) => ({ ...access, categoryId: 1 })),
      );

      const channels = [
        { id: 1, serverId: 1, categoryId: 1, name: "staff-chat", type: "SERVER_TEXT", isPrivate: true, position: 0 },
        { id: 2, serverId: 1, categoryId: 1, name: "Staff Voice", type: "SERVER_VOICE", isPrivate: true, position: 1 },
        { id: 3, serverId: 1, categoryId: 2, name: "announcements", type: "SERVER_TEXT", position: 0 },
        { id: 4, serverId: 1, categoryId: 2, name: "general", type: "SERVER_TEXT", position: 1, slowModeSeconds: 5 },
        { id: 5, serverId: 1, categoryId: 2, name: "introductions", type: "SERVER_TEXT", position: 2 },
        { id: 6, serverId: 1, categoryId: 3, name: "Lobby", type: "SERVER_VOICE", position: 0, userLimit: 10 },
        { id: 7, serverId: 1, categoryId: 3, name: "Streaming", type: "SERVER_VOICE", position: 1 },
        {
          id: 8,
          serverId: null,
          categoryId: null,
          name: "Project Discussion",
          type: "PRIVATE",
          position: 0,
          createdBy: 2,
        },
        ...Array.from({ length: 6 }, (_, index) => ({
          id: 9 + index,
          serverId: 2,
          categoryId: 4,
          name: `text-channel-${index + 1}`,
          type: "SERVER_TEXT",
          position: index,
        })),
        ...Array.from({ length: 6 }, (_, index) => ({
          id: 16 + index,
          serverId: 2,
          categoryId: 5,
          name: `voice-channel-${index + 1}`,
          type: "SERVER_VOICE",
          position: index,
        })),
      ].map((channel) => ({
        guid: demoGuid("channel", channel.id),
        createdBy: 1,
        isPrivate: false,
        slowModeSeconds: 0,
        userLimit: 0,
        syncedWithCategory: channel.categoryId !== null && ![3, 4].includes(channel.id),
        ...channel,
      }));
      await insert("Channels", channels);
      await insert("ChannelServerRoles", [
        ...[1, 2].flatMap((channelId) => staffAccess.map((access) => ({ ...access, channelId }))),
        {
          serverId: 1,
          channelId: 3,
          roleId: roleIds[1].member,
          allowPermissionMask: "0",
          denyPermissionMask: serializePermissions(combineChannelPermissions("send_messages", "upload_files")),
        },
      ]);
      await insert(
        "ChannelMembers",
        [2, 3, 5].map((userId) => ({
          channelId: 8,
          userId,
          role: userId === 2 ? "ADMIN" : "MEMBER",
        })),
      );

      const histories = [
        [1, [1, 2, 5], 100],
        [3, [1, 2, 5], 135],
        [4, [1, 2, 3, 5], 256],
        [5, [2, 3, 5], 67],
        [8, [2, 3, 5], 64],
        [9, [1, 2, 3], 1000],
        [10, [1, 2, 3], 1000],
        [11, [1, 2, 3], 4000],
        [12, [1, 2, 3], 10000],
        [13, [1, 2, 3], 10000],
        [14, [1, 2, 3], 25000],
      ];
      let messageCount = 0;
      for (const [channelId, authors, count] of histories) {
        const start = timestamp.getTime() - 7 * 86400000;
        await insert(
          "Messages",
          Array.from({ length: count }, (_, index) => ({
            guid: generateGuid("message"),
            channelId,
            createdBy: authors[index % authors.length],
            content: faker.lorem.sentence({ min: 1, max: 25 }),
            createdAt: new Date(start + index * 1000),
            updatedAt: new Date(start + index * 1000),
          })),
        );
        messageCount += count;
      }

      // Insert references after their targets; auto-increment IDs may not
      // restart at 1 after a seed is undone.
      const welcomeGuid = demoGuid("message", 1);
      const welcomeAt = new Date(timestamp.getTime() - 60000);
      const welcomeContent = "Welcome! Try replies, reactions, mentions, and the staff-only category.";
      await insert("Messages", [
        {
          guid: welcomeGuid,
          channelId: 4,
          createdBy: 1,
          content: welcomeContent,
          createdAt: welcomeAt,
          updatedAt: welcomeAt,
        },
      ]);
      const [welcome] = await queryInterface.sequelize.query(
        `SELECT ${q("id")} FROM ${q("Messages")} WHERE ${q("guid")} = :guid`,
        { replacements: { guid: welcomeGuid }, type: Sequelize.QueryTypes.SELECT, transaction },
      );
      await insert("Messages", [
        {
          guid: demoGuid("message", 2),
          channelId: 4,
          createdBy: 2,
          content: "<@user:3> Can you check the new channel settings?",
          replyToMessageId: welcome.id,
          forwardedFromMessageId: null,
          forwardedFromChannelId: null,
          mentionUserIds: JSON.stringify([3]),
          mentionDirectUserIds: JSON.stringify([3]),
          mentionRoleUserIds: JSON.stringify([]),
          mentionEveryone: false,
          isUrgent: true,
          createdAt: new Date(timestamp.getTime() - 30000),
        },
        {
          guid: demoGuid("message", 3),
          channelId: 8,
          createdBy: 2,
          content: welcomeContent,
          replyToMessageId: null,
          forwardedFromMessageId: welcome.id,
          forwardedFromChannelId: 4,
          mentionUserIds: null,
          mentionDirectUserIds: null,
          mentionRoleUserIds: null,
          mentionEveryone: false,
          isUrgent: false,
        },
      ]);
      await insert(
        "MessageReactions",
        [2, 3, 5].map((createdBy) => ({
          messageId: welcome.id,
          channelId: 4,
          createdBy,
          emojiKey: "👍",
          emoji: "👍",
        })),
      );
      await insert("ChannelPins", [{ channelId: 4, messageId: welcome.id, createdBy: 1 }]);
      await insert("ChannelReads", [{ userId: 3, channelId: 4, lastReadAt: welcomeAt }]);
      await insert("UserNotificationSettings", [{ userId: 3, serverId: 2, channelId: 0, level: "mentions" }]);
      await insert("UserPeerSettings", [{ userId: 3, peerId: 2, volumePercent: 80 }]);

      await insert(
        "Friendships",
        [
          [2, 1, "ACCEPTED"],
          [1, 3, "ACCEPTED"],
          [4, 1, "ACCEPTED"],
          [5, 1, "PENDING"],
          [1, 6, "PENDING"],
          [2, 3, "ACCEPTED"],
          [2, 5, "ACCEPTED"],
          [3, 5, "ACCEPTED"],
          [4, 6, "BLOCKED"],
        ].map(([initiatorId, recipientId, status]) => ({ initiatorId, recipientId, status })),
      );

      console.log(
        `Created ${userNames.length} demo users, 2 servers, ${roles.length} roles, ${channels.length} channels, and ${messageCount + 3} messages.`,
      );
    });
    console.log("Demo seed finished.");
  },

  async down(queryInterface, Sequelize) {
    const { Op, QueryTypes } = Sequelize;
    await queryInterface.sequelize.transaction(async (transaction) => {
      const findIds = async (table, type, ids) => {
        const q = (name) => queryInterface.quoteIdentifier(name);
        const rows = await queryInterface.sequelize.query(
          `SELECT ${q("id")} FROM ${q(table)} WHERE ${q("guid")} IN (:guids)`,
          { replacements: { guids: ids.map((id) => demoGuid(type, id)) }, type: QueryTypes.SELECT, transaction },
        );
        return rows.map((row) => row.id);
      };
      const users = await findIds(
        "Users",
        "user",
        userNames.map((_, index) => index + 1),
      );
      const servers = await findIds("Servers", "server", serverIds);
      const channels = await findIds("Channels", "channel", channelIds);
      const remove = (table, where) => queryInterface.bulkDelete(table, where, { transaction });
      // Several migration tables intentionally have no database foreign keys.
      // Delete this fixture's dependents explicitly, without truncating tables.
      await remove("MessageReactions", { channelId: channels });
      await remove("ChannelPins", { channelId: channels });
      await remove("ChannelReads", { [Op.or]: [{ channelId: channels }, { userId: users }] });
      await remove("Messages", { channelId: channels });
      await remove("ChannelServerRoles", { channelId: channels });
      await remove("ChannelMembers", { [Op.or]: [{ channelId: channels }, { userId: users }] });
      await remove("Channels", { id: channels });
      for (const table of [
        "CategoryServerRoles",
        "ServerInviteLinks",
        "ServerAuditLogs",
        "ServerInvites",
        "ServerBans",
        "ModerationNotices",
        "UserNotificationSettings",
      ]) {
        await remove(table, { serverId: servers });
      }
      await remove("ChannelCategories", { serverId: servers });
      await queryInterface.bulkUpdate("Servers", { defaultRoleId: null }, { id: servers }, { transaction });
      await remove("ServerMemberRoles", { [Op.or]: [{ serverId: servers }, { userId: users }] });
      await remove("ServerMembers", { [Op.or]: [{ serverId: servers }, { userId: users }] });
      await remove("ServerRoles", { serverId: servers });
      await remove("Servers", { id: servers });
      await remove("UserPeerSettings", { [Op.or]: [{ userId: users }, { peerId: users }] });
      await remove("Friendships", { [Op.or]: [{ initiatorId: users }, { recipientId: users }] });
      await remove("UserTokens", { userId: users });
      await remove("UserIpAddresses", { userId: users });
      await remove("UserAuthMethods", { userId: users });
      await remove("UserProfiles", { userId: users });
      await remove("Users", { id: users });
    });
  },
};
