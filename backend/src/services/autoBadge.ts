import { Op, UniqueConstraintError } from "sequelize";
import {
  AVATAR_SHAPES,
  BadgeAction,
  BadgeRuleField,
  IAvatarShape,
  IBadgeFacts,
  IBadgeRule,
  INSTANCE_BADGE_SCOPE,
  UserInstanceRole,
  badgeRuleActions,
  badgeRuleFields,
  evaluateBadgeRule,
  normalizeBadgeRule,
} from "@refract-chat/sdk";

import database from "../../models";
import BadgeService from "./badge";

const { Badge, UserBadge, UserActionCount, User, UserProfile } = database;

type ActiveRule = {
  badgeId: number;
  rule: IBadgeRule;
  fields: BadgeRuleField[];
  actions: BadgeAction[];
  // depends on the date, so can start to hold without anyone doing anything
  timed: boolean;
  profile: boolean;
};

// other processes' rule changes show up within this long
const RULE_CACHE_MS = 30_000;
const SWEEP_BATCH = 200;
const TIMED_SWEEP_MS = 60 * 60 * 1000;
// accounts waiting for approval, or refused it, earn nothing
const INELIGIBLE_ROLES = [UserInstanceRole.NEW, UserInstanceRole.DENIED];

let cache: { at: number; rules: ActiveRule[] } | null = null;
// bumped by invalidate(), so a load that started before a change is not cached
let generation = 0;
const pending = new Set<Promise<unknown>>();
let sweepTimer: ReturnType<typeof setInterval> | null = null;

/** a stored rule, or null if it is missing or no longer valid; some dialects hand JSON columns back as text */
export function readBadgeRule(value: unknown): IBadgeRule | null {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value) return null;
  const result = normalizeBadgeRule(value);
  return result.ok ? result.rule : null;
}

/**
 * Giving instance badges out by their auto-assign rules.
 *
 * Rules are checked for one person when something they did could change the
 * answer: an action a rule counts, saving their profile, or connecting (which
 * also catches anything missed, such as a rule switched on while they were
 * away). Switching a rule on or changing it checks everyone, and rules about
 * account age are checked for everyone hourly, since those start to hold
 * without anyone doing anything.
 *
 * Checks run in the background, after the request that caused them has its
 * answer; a failure is logged and never fails that request. Badges are only
 * ever given here, not taken: once earned, a badge stays until someone takes
 * it away, and then it can be earned again.
 */
export default class AutoBadgeService {
  /** forget the cached rules; called whenever a badge changes */
  static invalidate(): void {
    cache = null;
    generation++;
  }

  private static track(work: () => Promise<unknown>): void {
    const promise: Promise<unknown> = work()
      .catch((error) => console.error("auto-assigned badge check failed", error))
      .finally(() => pending.delete(promise));
    pending.add(promise);
  }

  /** wait for background checks to finish; for tests and shutdown */
  static async idle(): Promise<void> {
    while (pending.size) await Promise.all([...pending]);
  }

  static async activeRules(): Promise<ActiveRule[]> {
    if (cache && Date.now() - cache.at < RULE_CACHE_MS) return cache.rules;
    const started = generation;
    const badges = await Badge.findAll({
      where: { serverId: INSTANCE_BADGE_SCOPE, autoAssign: true },
      attributes: ["id", "autoRule"],
    });
    const rules = badges.flatMap((badge): ActiveRule[] => {
      const rule = readBadgeRule(badge.autoRule);
      if (!rule) return [];
      const fields = badgeRuleFields(rule);
      return [
        {
          badgeId: badge.id,
          rule,
          fields,
          actions: badgeRuleActions(rule),
          timed: fields.includes("account.created"),
          profile: fields.some((field) => field.startsWith("profile.")),
        },
      ];
    });
    if (started === generation) cache = { at: Date.now(), rules };
    return rules;
  }

  /** someone did something; counted only if a rule asks about it */
  static recordAction(userId: number, action: BadgeAction): void {
    this.track(async () => {
      const rules = (await this.activeRules()).filter((rule) => rule.actions.includes(action));
      if (rules.length === 0) return;
      await this.increment(userId, action);
      await this.evaluate(userId, rules);
    });
  }

  /** someone saved their profile */
  static profileChanged(userId: number): void {
    this.track(async () =>
      this.evaluate(
        userId,
        (await this.activeRules()).filter((rule) => rule.profile),
      ),
    );
  }

  /** someone connected: check every rule, catching up on any that started to hold while they were away */
  static connected(userId: number): void {
    this.track(async () => this.evaluate(userId, await this.activeRules()));
  }

  /** a rule was switched on or changed: give it to everyone who already meets it */
  static ruleChanged(badgeId: number): void {
    this.invalidate();
    this.track(() => this.sweep((rule) => rule.badgeId === badgeId));
  }

  /** check the rules about account age for everyone, hourly, in the API server so awards reach people live */
  static startSchedule(): void {
    if (sweepTimer) return;
    sweepTimer = setInterval(() => this.track(() => this.sweep((rule) => rule.timed)), TIMED_SWEEP_MS);
    sweepTimer.unref?.();
  }

  private static async increment(userId: number, action: BadgeAction): Promise<void> {
    try {
      const [row, created] = await UserActionCount.findOrCreate({
        where: { userId, action },
        defaults: { userId, action, count: 1 },
      });
      if (!created) await row.increment("count");
    } catch (error) {
      // two actions at once can both try to create the row; the loser adds to the winner's
      if (!(error instanceof UniqueConstraintError)) throw error;
      await UserActionCount.increment("count", { where: { userId, action } });
    }
  }

  /** check someone against rules, giving them every badge they now meet; returns the badges given */
  static async evaluate(userId: number, rules: ActiveRule[]): Promise<number[]> {
    if (rules.length === 0) return [];
    const held = await UserBadge.findAll({
      where: { userId, badgeId: { [Op.in]: rules.map((rule) => rule.badgeId) } },
      attributes: ["badgeId"],
    });
    const heldIds = new Set(held.map((row) => row.badgeId));
    const open = rules.filter((rule) => !heldIds.has(rule.badgeId));
    if (open.length === 0) return [];

    const facts = await this.facts(
      userId,
      open.flatMap((rule) => rule.fields),
    );
    if (!facts) return [];

    const awarded: number[] = [];
    for (const rule of open) {
      if (evaluateBadgeRule(rule.rule, facts) && (await this.award(rule.badgeId, userId))) awarded.push(rule.badgeId);
    }
    return awarded;
  }

  /** what the given fields need to know about someone, or null if they cannot earn badges */
  static async facts(userId: number, fields: BadgeRuleField[]): Promise<IBadgeFacts | null> {
    const user = await User.findByPk(userId, {
      attributes: ["id", "createdAt", "instanceRole", "avatarShape", "displayName", "icon", "banner", "background"],
    });
    if (!user || INELIGIBLE_ROLES.includes(user.instanceRole)) return null;

    const actions = [...new Set(fields)].filter((field) => field.startsWith("action.")).map((field) => field.slice(7));
    const counts =
      actions.length > 0
        ? await UserActionCount.findAll({
            where: { userId, action: { [Op.in]: actions } },
            attributes: ["action", "count"],
          })
        : [];

    const profileParts = ["profile.pronouns", "profile.bio", "profile.colors", "profile.custom_css"];
    const profile = fields.some((field) => profileParts.includes(field))
      ? await UserProfile.findByPk(userId, {
          attributes: ["pronouns", "bio", "primaryColor", "accentColor", "customCss"],
        })
      : null;

    const shape = AVATAR_SHAPES.includes(user.avatarShape) ? (user.avatarShape as IAvatarShape) : "circle";
    return {
      now: Date.now(),
      accountCreatedAt: user.createdAt ? new Date(user.createdAt).getTime() : null,
      avatarShape: shape,
      actions: Object.fromEntries(counts.map((row) => [row.action, Number(row.count)])),
      profile: {
        display_name: !!user.displayName,
        avatar: !!user.icon,
        banner: !!user.banner,
        background: !!user.background,
        pronouns: !!profile?.pronouns,
        bio: !!profile?.bio,
        colors: !!(profile?.primaryColor || profile?.accentColor),
        custom_css: !!profile?.customCss?.trim(),
      },
    };
  }

  /** give a badge by its rule; false if they already have it, or it stopped being automatic */
  private static async award(badgeId: number, userId: number): Promise<boolean> {
    // the cached rules can be a little behind a change made in another process
    const current = await Badge.count({ where: { id: badgeId, autoAssign: true } });
    if (current === 0) return false;
    try {
      await UserBadge.create({
        badgeId,
        userId,
        serverId: INSTANCE_BADGE_SCOPE,
        assignedBy: null,
        auto: true,
        seenAt: null,
      });
    } catch (error) {
      if (error instanceof UniqueConstraintError) return false;
      throw error;
    }
    await BadgeService.announceAward(userId, badgeId);
    return true;
  }

  /** check every eligible account against the rules `filter` picks, a batch at a time */
  static async sweep(filter: (rule: ActiveRule) => boolean = () => true): Promise<number> {
    const rules = (await this.activeRules()).filter(filter);
    if (rules.length === 0) return 0;
    let awarded = 0;
    let lastId = 0;
    for (;;) {
      const users = await User.findAll({
        where: { id: { [Op.gt]: lastId }, instanceRole: { [Op.notIn]: INELIGIBLE_ROLES } },
        attributes: ["id"],
        order: [["id", "ASC"]],
        limit: SWEEP_BATCH,
      });
      if (users.length === 0) break;
      for (const user of users) awarded += (await this.evaluate(user.id, rules)).length;
      lastId = users[users.length - 1].id;
    }
    return awarded;
  }
}
