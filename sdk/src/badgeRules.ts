import type { BadgeRuleField, BadgeRuleOperator, IBadgeCondition, IBadgeFacts, IBadgeRule } from "./types/api.base.js";
import {
  AVATAR_SHAPES,
  BADGE_ACTIONS,
  BADGE_PROFILE_FIELDS,
  MAX_BADGE_RULE_CONDITIONS,
  MAX_BADGE_RULE_COUNT,
  MAX_BADGE_RULE_GROUPS,
  type BadgeAction,
  type BadgeProfileField,
  type IAvatarShape,
} from "./types/const.js";

/**
 * Auto-assigned badges: the rules instance admins build, and checking someone
 * against them.
 *
 * Shared so the condition builder offers exactly what the server accepts, and
 * describes a rule in the same words the server would. The server gathers the
 * facts (`IBadgeFacts`) and awards; this only decides.
 */

export type BadgeRuleFieldKind = "count" | "date" | "shape" | "presence";
export type BadgeRuleValueKind = "none" | "count" | "years" | "days" | "date" | "shape";

export interface IBadgeRuleFieldInfo {
  field: BadgeRuleField;
  group: "Actions" | "Account" | "Profile" | "Voice session";
  label: string;
  kind: BadgeRuleFieldKind;
}

export interface IBadgeRuleOperatorInfo {
  operator: BadgeRuleOperator;
  label: string;
  // how the condition builder lists it, where `label` alone would be ambiguous
  menu?: string;
  value: BadgeRuleValueKind;
}

const ACTION_LABELS: Record<BadgeAction, string> = {
  message: "Sent a message",
  attachment: "Sent a file",
  gif: "Sent a GIF",
  reaction: "Reacted to a message",
  buzz: "Sent a /buzz",
  urgent_message: "Sent an urgent /! message",
  poll_create: "Started a poll",
  poll_vote: "Voted in a poll",
  message_pin: "Pinned a message",
  voice_join: "Joined a voice channel",
  screen_share: "Shared their screen",
  webcam: "Turned their camera on",
  server_create: "Created a server",
  server_join: "Joined a server",
  friend_add: "Made a friend",
};

const PROFILE_LABELS: Record<BadgeProfileField, string> = {
  display_name: "Display name",
  pronouns: "Tagline",
  bio: "About me",
  avatar: "Profile picture",
  banner: "Banner",
  background: "Panel background",
  colors: "Theme colours",
  custom_css: "Custom CSS",
};

/** Everything a rule can ask about, in the order the condition builder lists it. */
export const BADGE_RULE_FIELDS: readonly IBadgeRuleFieldInfo[] = [
  ...BADGE_ACTIONS.map((action): IBadgeRuleFieldInfo => ({
    field: `action.${action}`,
    group: "Actions",
    label: ACTION_LABELS[action],
    kind: "count",
  })),
  { field: "account.created", group: "Account", label: "Account", kind: "date" },
  { field: "profile.avatar_shape", group: "Profile", label: "Picture shape", kind: "shape" },
  ...BADGE_PROFILE_FIELDS.map((part): IBadgeRuleFieldInfo => ({
    field: `profile.${part}`,
    group: "Profile",
    label: PROFILE_LABELS[part],
    kind: "presence",
  })),
];

const FIELDS_BY_KEY = new Map(BADGE_RULE_FIELDS.map((info) => [info.field as string, info]));

export const BADGE_RULE_OPERATORS: Readonly<Record<BadgeRuleFieldKind, readonly IBadgeRuleOperatorInfo[]>> = {
  count: [
    { operator: "first_time", label: "for the first time", value: "none" },
    { operator: "at_least", label: "at least", value: "count" },
  ],
  date: [
    { operator: "years_at_least", label: "is at least", menu: "is at least (years)", value: "years" },
    { operator: "days_at_least", label: "is at least", menu: "is at least (days)", value: "days" },
    { operator: "before", label: "was created before", value: "date" },
    { operator: "on_or_after", label: "was created on or after", value: "date" },
  ],
  shape: [
    { operator: "is", label: "is", value: "shape" },
    { operator: "is_not", label: "is not", value: "shape" },
  ],
  presence: [
    { operator: "is_set", label: "is filled in", value: "none" },
    { operator: "is_empty", label: "is empty", value: "none" },
  ],
};

/** the most years or days an account-age condition may ask for */
const MAX_YEARS = 100;
const MAX_DAYS = 36_500;
const DAY_MS = 86_400_000;

export function badgeRuleFieldInfo(field: string): IBadgeRuleFieldInfo | null {
  return FIELDS_BY_KEY.get(field) ?? null;
}

export function badgeRuleOperatorInfo(field: string, operator: string): IBadgeRuleOperatorInfo | null {
  const info = badgeRuleFieldInfo(field);
  return info ? (BADGE_RULE_OPERATORS[info.kind].find((item) => item.operator === operator) ?? null) : null;
}

/** a sensible value for an operator, so switching operator in the builder never leaves a condition half-filled */
export function defaultBadgeRuleValue(kind: BadgeRuleValueKind): number | string | null {
  switch (kind) {
    case "count":
      return 10;
    case "years":
      return 1;
    case "days":
      return 30;
    case "date":
      return new Date().toISOString().slice(0, 10);
    case "shape":
      return "hexagon";
    default:
      return null;
  }
}

/** a condition on `field` with its first operator, ready to be edited */
export function newBadgeCondition(field: BadgeRuleField = "action.message"): IBadgeCondition {
  const info = badgeRuleFieldInfo(field) ?? BADGE_RULE_FIELDS[0];
  const operator = BADGE_RULE_OPERATORS[info.kind][0];
  const value = defaultBadgeRuleValue(operator.value);
  return { field: info.field, operator: operator.operator, ...(value === null ? {} : { value }) };
}

/** midnight UTC at the start of a YYYY-MM-DD date, or null if it isn't one */
function parseDay(value: unknown): number | null {
  if (typeof value !== "string" || value.length !== 10 || value[4] !== "-" || value[7] !== "-") return null;
  const [year, month, day] = value.split("-").map((part) => Number(part));
  if (![year, month, day].every(Number.isInteger) || year < 1970 || year > 9999) return null;
  const time = Date.UTC(year, month - 1, day);
  // Date.UTC rolls 2026-02-31 over into March; refuse it instead
  const check = new Date(time);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return time;
}

export type BadgeRuleResult = { ok: true; rule: IBadgeRule } | { ok: false; message: string };

function normalizeCondition(input: unknown): IBadgeCondition | string {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const field = typeof body.field === "string" ? badgeRuleFieldInfo(body.field) : null;
  if (!field) return "Choose what each condition checks.";
  const operator = typeof body.operator === "string" ? badgeRuleOperatorInfo(field.field, body.operator) : null;
  if (!operator) return `Choose how "${field.label}" is checked.`;

  const base = { field: field.field, operator: operator.operator };
  const value = body.value;
  const whole = (max: number, what: string): IBadgeCondition | string => {
    const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
    if (typeof number !== "number" || !Number.isInteger(number) || number < 1 || number > max) {
      return `${what} must be a whole number from 1 to ${max.toLocaleString("en")}.`;
    }
    return { ...base, value: number };
  };

  switch (operator.value) {
    case "none":
      return base;
    case "count":
      return whole(MAX_BADGE_RULE_COUNT, `"${field.label}" times`);
    case "years":
      return whole(MAX_YEARS, "Years");
    case "days":
      return whole(MAX_DAYS, "Days");
    case "date":
      return parseDay(value) === null
        ? "Dates must be real days, written like 2026-01-31."
        : { ...base, value: value as string };
    case "shape":
      return AVATAR_SHAPES.includes(value as IAvatarShape)
        ? { ...base, value: value as IAvatarShape }
        : "Choose a picture shape.";
  }
}

/**
 * Tidy a rule someone built, or say what is wrong with it. Empty criteria
 * groups are dropped, as a blank row left in the builder is not a mistake
 * worth stopping for; a rule with no conditions at all is refused.
 */
export function normalizeBadgeRule(input: unknown): BadgeRuleResult {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (!Array.isArray(body.groups)) return { ok: false, message: "Add at least one condition." };

  const groups: IBadgeRule["groups"] = [];
  for (const group of body.groups) {
    const conditions =
      (group && typeof group === "object" ? (group as Record<string, unknown>).conditions : null) ?? [];
    if (!Array.isArray(conditions)) return { ok: false, message: "Each criteria group needs a list of conditions." };
    if (conditions.length === 0) continue;
    if (conditions.length > MAX_BADGE_RULE_CONDITIONS) {
      return { ok: false, message: `A criteria group can have at most ${MAX_BADGE_RULE_CONDITIONS} conditions.` };
    }
    const normalized: IBadgeCondition[] = [];
    for (const condition of conditions) {
      const result = normalizeCondition(condition);
      if (typeof result === "string") return { ok: false, message: result };
      normalized.push(result);
    }
    groups.push({ conditions: normalized });
  }

  if (groups.length === 0) return { ok: false, message: "Add at least one condition." };
  if (groups.length > MAX_BADGE_RULE_GROUPS) {
    return { ok: false, message: `A rule can have at most ${MAX_BADGE_RULE_GROUPS} criteria groups.` };
  }
  return { ok: true, rule: { groups } };
}

/** the date `years` whole years after `time`; 29 February rolls to 1 March in other years */
function addYears(time: number, years: number): number {
  const date = new Date(time);
  date.setUTCFullYear(date.getUTCFullYear() + years);
  return date.getTime();
}

export function evaluateBadgeCondition(condition: IBadgeCondition, facts: IBadgeFacts): boolean {
  const [scope, name] = splitField(condition.field);
  const value = condition.value;

  if (scope === "action") {
    const count = facts.actions[name as BadgeAction] ?? 0;
    if (condition.operator === "first_time") return count >= 1;
    if (condition.operator === "at_least") return count >= Number(value);
    return false;
  }

  if (condition.field === "account.created") {
    const created = facts.accountCreatedAt;
    if (created === null) return false;
    switch (condition.operator) {
      case "years_at_least":
        return addYears(created, Number(value)) <= facts.now;
      case "days_at_least":
        return created + Number(value) * DAY_MS <= facts.now;
      case "before":
      case "on_or_after": {
        const day = parseDay(value);
        if (day === null) return false;
        return condition.operator === "before" ? created < day : created >= day;
      }
      default:
        return false;
    }
  }

  if (condition.field === "profile.avatar_shape") {
    if (condition.operator === "is") return facts.avatarShape === value;
    if (condition.operator === "is_not") return facts.avatarShape !== value;
    return false;
  }

  if (scope === "profile") {
    const filled = !!facts.profile[name as BadgeProfileField];
    if (condition.operator === "is_set") return filled;
    if (condition.operator === "is_empty") return !filled;
  }
  return false;
}

/** true when every condition in some criteria group holds */
export function evaluateBadgeRule(rule: IBadgeRule, facts: IBadgeFacts): boolean {
  return rule.groups.some(
    (group) =>
      group.conditions.length > 0 && group.conditions.every((condition) => evaluateBadgeCondition(condition, facts)),
  );
}

function splitField(field: string): [string, string] {
  const dot = field.indexOf(".");
  return dot < 0 ? [field, ""] : [field.slice(0, dot), field.slice(dot + 1)];
}

/** every field a rule asks about, once each, so the server only gathers those facts */
export function badgeRuleFields(rule: IBadgeRule): BadgeRuleField[] {
  return [...new Set(rule.groups.flatMap((group) => group.conditions.map((condition) => condition.field)))];
}

/** the actions a rule counts, so the server only keeps counts someone will read */
export function badgeRuleActions(rule: IBadgeRule): BadgeAction[] {
  return badgeRuleFields(rule)
    .map(splitField)
    .filter(([scope]) => scope === "action")
    .map(([, name]) => name as BadgeAction);
}

const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString("en")} ${count === 1 ? one : many}`;

/** one condition in words, e.g. "Sent a /buzz for the first time" */
export function describeBadgeCondition(condition: IBadgeCondition): string {
  const field = badgeRuleFieldInfo(condition.field);
  const operator = badgeRuleOperatorInfo(condition.field, condition.operator);
  if (!field || !operator) return "An unknown condition";
  const value = condition.value;
  switch (operator.value) {
    case "count":
      return `${field.label} ${operator.label} ${plural(Number(value), "time", "times")}`;
    case "years":
      return `${field.label} ${operator.label} ${plural(Number(value), "year", "years")} old`;
    case "days":
      return `${field.label} ${operator.label} ${plural(Number(value), "day", "days")} old`;
    case "date":
    case "shape":
      return `${field.label} ${operator.label} ${value}`;
    default:
      return `${field.label} ${operator.label}`;
  }
}

/** a whole rule in words: conditions joined by "and", criteria groups by "or" */
export function describeBadgeRule(rule: IBadgeRule): string {
  const groups = rule.groups
    .filter((group) => group.conditions.length > 0)
    .map((group) => group.conditions.map(describeBadgeCondition).join(" and "));
  return groups.length > 1 ? groups.map((text) => `(${text})`).join(" or ") : (groups[0] ?? "Nothing");
}
