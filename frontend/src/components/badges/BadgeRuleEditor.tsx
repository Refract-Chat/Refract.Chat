import { useId, useMemo, useRef, useState } from "react";
import { ArrowLeft, Plus, Sparkles, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import {
  api,
  AVATAR_SHAPES,
  BADGE_RULE_FIELDS,
  BADGE_RULE_OPERATORS,
  MAX_BADGE_RULE_CONDITIONS,
  MAX_BADGE_RULE_GROUPS,
  badgeRuleFieldInfo,
  badgeRuleOperatorInfo,
  defaultBadgeRuleValue,
  describeBadgeRule,
  newBadgeCondition,
  normalizeBadgeRule,
  toApiErrorResponse,
  type BadgeRuleField,
  type BadgeRuleOperator,
  type IBadge,
  type IBadgeCondition,
} from "@refract-chat/sdk";

import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { BadgeTile } from "./BadgeIcon";
import { InfoHint } from "../ui/info-hint";
import { dateInputLang } from "../../lib/systemDateFormat";

// what the builder edits: the rule, with keys so rows keep their inputs while others come and go
type DraftCondition = IBadgeCondition & { key: number };
type DraftGroup = { key: number; conditions: DraftCondition[] };

const FIELD_GROUPS = ["Actions", "Voice session", "Account", "Profile"] as const;
const selectClass = "rounded-md border border-input bg-input-background px-2 py-1.5 text-sm text-foreground";

/**
 * The condition builder for an instance badge's auto-assign rule, laid out
 * like ServiceNow's: each criteria group is a list of conditions that must all
 * hold ("AND"), and the badge is given when any group does ("New criteria",
 * or "OR"). What it accepts and how it describes a rule come from the sdk, so
 * it matches what the server will check.
 */
export function BadgeRuleEditor({
  badge,
  startOn,
  onDone,
}: {
  badge: IBadge;
  // opened by switching auto-assign on for a badge with no rule yet
  startOn: boolean;
  onDone: () => void;
}) {
  const nextKey = useRef(0);
  const key = () => ++nextKey.current;
  const [groups, setGroups] = useState<DraftGroup[]>(() => {
    const saved = badge.autoRule?.groups ?? [{ conditions: [newBadgeCondition("action.buzz")] }];
    return saved.map((group) => ({
      key: key(),
      conditions: group.conditions.map((condition) => ({ ...condition, key: key() })),
    }));
  });
  const [autoAssign, setAutoAssign] = useState(badge.autoAssign || startOn);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const switchId = useId();

  const checked = useMemo(
    () =>
      normalizeBadgeRule({
        groups: groups.map((group) => ({ conditions: group.conditions.map(({ key: _key, ...rest }) => rest) })),
      }),
    [groups],
  );

  const updateCondition = (groupKey: number, conditionKey: number, change: (old: DraftCondition) => DraftCondition) =>
    setGroups((current) =>
      current.map((group) =>
        group.key !== groupKey
          ? group
          : {
              ...group,
              conditions: group.conditions.map((condition) =>
                condition.key === conditionKey ? change(condition) : condition,
              ),
            },
      ),
    );

  const removeCondition = (groupKey: number, conditionKey: number) =>
    setGroups((current) =>
      current
        .map((group) =>
          group.key !== groupKey
            ? group
            : { ...group, conditions: group.conditions.filter((condition) => condition.key !== conditionKey) },
        )
        // a group left with nothing in it goes too, unless it is the only one
        .filter((group, _index, all) => group.conditions.length > 0 || all.length === 1),
    );

  const addCondition = (groupKey: number) =>
    setGroups((current) =>
      current.map((group) =>
        group.key === groupKey
          ? { ...group, conditions: [...group.conditions, { ...newBadgeCondition(), key: key() }] }
          : group,
      ),
    );

  const addGroup = () =>
    setGroups((current) => [...current, { key: key(), conditions: [{ ...newBadgeCondition(), key: key() }] }]);

  const save = async (changes: { autoAssign: boolean; autoRule: IBadge["autoRule"] }) => {
    setSaving(true);
    setError(null);
    try {
      await api.badges.updateBadge(badge.id, changes);
      toast.success(
        changes.autoAssign
          ? `${badge.name} is now given automatically`
          : changes.autoRule
            ? "Rule saved"
            : `Removed the rule from ${badge.name}`,
      );
      onDone();
    } catch (saveError) {
      setError(toApiErrorResponse(saveError).message || "The rule could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 animate-in fade-in duration-300">
      <button
        type="button"
        onClick={onDone}
        className="inline-flex items-center gap-1.5 text-sm text-foreground/60 hover:text-foreground">
        <ArrowLeft size={16} /> Back to badges
      </button>

      <div className="flex items-center gap-3">
        <BadgeTile badge={badge} className="h-12 w-12" />
        <div className="min-w-0">
          <p className="font-semibold text-foreground">Auto-assign {badge.name}</p>
          <p className="text-xs text-foreground/55">
            Given automatically to everyone who meets these conditions, with a "badge unlocked" popup.
          </p>
        </div>
      </div>

      <div className="space-y-2" data-testid="badge-rule-groups">
        {groups.map((group, groupIndex) => (
          <div key={group.key} className="space-y-2">
            {groupIndex > 0 && (
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-foreground/50">
                <span className="h-px flex-1 bg-foreground/10" /> or <span className="h-px flex-1 bg-foreground/10" />
              </div>
            )}
            <section
              aria-label={`Criteria ${groupIndex + 1}`}
              className="space-y-2 rounded-lg border border-foreground/10 bg-foreground/5 p-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-foreground/60">
                {group.conditions.length > 1 ? "All of these conditions" : "Condition"}
              </p>
              {group.conditions.map((condition, conditionIndex) => (
                <div key={condition.key} className="space-y-2">
                  {conditionIndex > 0 && <p className="text-[11px] font-semibold text-foreground/45">AND</p>}
                  <ConditionRow
                    condition={condition}
                    label={`Condition ${conditionIndex + 1} of criteria ${groupIndex + 1}`}
                    onChange={(change) => updateCondition(group.key, condition.key, change)}
                    onRemove={
                      groups.length > 1 || group.conditions.length > 1
                        ? () => removeCondition(group.key, condition.key)
                        : undefined
                    }
                  />
                </div>
              ))}
              <button
                type="button"
                disabled={group.conditions.length >= MAX_BADGE_RULE_CONDITIONS}
                onClick={() => addCondition(group.key)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-foreground/70 hover:bg-foreground/10 disabled:opacity-40">
                <Plus size={13} /> AND
              </button>
            </section>
          </div>
        ))}
        <button
          type="button"
          disabled={groups.length >= MAX_BADGE_RULE_GROUPS}
          onClick={addGroup}
          className="inline-flex items-center gap-1 rounded-md border border-dashed border-foreground/20 px-3 py-1.5 text-xs font-medium text-foreground/70 hover:bg-foreground/5 disabled:opacity-40">
          <Plus size={13} /> New criteria (OR)
        </button>
      </div>

      <div className="rounded-lg border border-foreground/10 p-3 text-sm">
        <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-foreground/60">
          <Sparkles size={13} /> Given when
          <InfoHint className="ml-0">
            Actions are counted from when a rule that asks about them is switched on. Switching this on gives the badge
            to everyone who already qualifies; anniversaries are checked hourly.
          </InfoHint>
        </p>
        <p className="mt-1 text-foreground" data-testid="badge-rule-summary">
          {checked.ok ? describeBadgeRule(checked.rule) : <span className="text-red-400">{checked.message}</span>}
        </p>
      </div>

      <label htmlFor={switchId} className="flex items-center gap-3 text-sm text-foreground">
        <Switch id={switchId} checked={autoAssign} onCheckedChange={setAutoAssign} />
        Assign automatically
      </label>

      {error && <p className="text-sm text-red-400">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {badge.autoRule && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void save({ autoAssign: false, autoRule: null })}
            className="mr-auto inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-sm text-red-400 hover:bg-red-500/10 disabled:opacity-50">
            <Trash2 size={14} /> Remove rule
          </button>
        )}
        <button
          type="button"
          onClick={onDone}
          className="rounded-md px-4 py-2 text-sm text-foreground/70 hover:text-foreground">
          Cancel
        </button>
        <button
          type="button"
          disabled={saving || !checked.ok}
          onClick={() => checked.ok && void save({ autoAssign, autoRule: checked.rule })}
          className="rounded-md bg-[var(--button-bg)] px-4 py-2 text-sm font-medium text-[var(--button-text)] hover:opacity-90 disabled:opacity-50">
          {saving ? "Saving…" : "Save rule"}
        </button>
      </div>
    </div>
  );
}

/** field, operator and value: "Sent a /buzz" "for the first time" */
function ConditionRow({
  condition,
  label,
  onChange,
  onRemove,
}: {
  condition: DraftCondition;
  label: string;
  onChange: (change: (old: DraftCondition) => DraftCondition) => void;
  onRemove?: () => void;
}) {
  const field = badgeRuleFieldInfo(condition.field) ?? BADGE_RULE_FIELDS[0];
  const operators = BADGE_RULE_OPERATORS[field.kind];
  const operator = badgeRuleOperatorInfo(condition.field, condition.operator) ?? operators[0];

  const chooseField = (value: string) =>
    onChange((old) => ({ ...newBadgeCondition(value as BadgeRuleField), key: old.key }));

  const chooseOperator = (value: string) =>
    onChange((old) => {
      const next = badgeRuleOperatorInfo(old.field, value);
      if (!next) return old;
      // keep what was typed while the kind of value stays the same
      const keep = operator.value === next.value;
      const fresh = defaultBadgeRuleValue(next.value);
      const { value: _value, ...rest } = old;
      const nextValue = keep ? old.value : fresh;
      return {
        ...rest,
        operator: value as BadgeRuleOperator,
        ...(nextValue === null || nextValue === undefined ? {} : { value: nextValue }),
      };
    });

  const setValue = (value: string | number) => onChange((old) => ({ ...old, value }));

  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2">
      <select
        aria-label="Field"
        value={field.field}
        onChange={(event) => chooseField(event.target.value)}
        className={`${selectClass} min-w-0 flex-1 basis-44`}>
        {FIELD_GROUPS.map((group) => (
          <optgroup key={group} label={group}>
            {BADGE_RULE_FIELDS.filter((info) => info.group === group).map((info) => (
              <option key={info.field} value={info.field}>
                {info.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>

      <select
        aria-label="Operator"
        value={operator.operator}
        onChange={(event) => chooseOperator(event.target.value)}
        className={`${selectClass} max-w-full shrink-0`}>
        {operators.map((item) => (
          <option key={item.operator} value={item.operator}>
            {item.menu ?? item.label}
          </option>
        ))}
      </select>

      {(operator.value === "count" || operator.value === "years" || operator.value === "days") && (
        <span className="flex items-center gap-1.5 text-sm text-foreground/70">
          <Input
            aria-label="Value"
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            value={condition.value ?? ""}
            onChange={(event) => setValue(event.target.value)}
            className="w-24"
          />
          {operator.value === "count" ? "times" : operator.value === "years" ? "years old" : "days old"}
        </span>
      )}
      {operator.value === "date" && (
        <Input
          aria-label="Value"
          type="date"
          lang={dateInputLang}
          value={typeof condition.value === "string" ? condition.value : ""}
          onChange={(event) => setValue(event.target.value)}
          className="w-40"
        />
      )}
      {operator.value === "shape" && (
        <select
          aria-label="Value"
          value={String(condition.value ?? "")}
          onChange={(event) => setValue(event.target.value)}
          className={selectClass}>
          {AVATAR_SHAPES.map((shape) => (
            <option key={shape} value={shape}>
              {shape}
            </option>
          ))}
        </select>
      )}

      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${label.toLowerCase()}`}
          onClick={onRemove}
          className="rounded-md p-1.5 text-foreground/50 hover:bg-foreground/10 hover:text-foreground">
          <X size={14} />
        </button>
      )}
    </div>
  );
}
