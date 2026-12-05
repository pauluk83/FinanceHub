import { useEffect, useMemo, useState } from 'react';
import type { Dataset } from '../../../../core/engine';
import { Badge, Table } from '../../components';
import type { ImportRule } from '../../../../core/importRules';
import { normaliseCategory } from '../../../../core/categories';
import {
  buildPersonImportRules,
  matchesPersonName,
  normalisePersonAliases,
  personCategoryRuleProblem,
  personImportProfiles,
  personNameRuleProblem,
  type PersonNameProfile,
} from '../../../../core/personImport';
import type { StageRow } from './staging';

type PersonDraft = {
  aliases: string;
  category: string;
  touchedAliases: boolean;
  touchedCategory: boolean;
};

type PersonImportPanelProps = {
  ds: Dataset;
  /** The reviewed rows from this source, so a rule can be applied at once. */
  staged: StageRow[];
  onSaveRules: (rules: ImportRule[], removeIds: string[]) => void;
  onRemoveRules: (ruleIds: string[]) => void;
};

/** Saved values win; with no saved name rule, show what the log detected. */
function draftFor(profile: PersonNameProfile): PersonDraft {
  return {
    aliases: profile.rule?.aliases?.length ? profile.rule.aliases.join(', ') : profile.aliases.join(', '),
    category: profile.rule
      ? normaliseCategory(profile.categoryRule?.category ?? profile.rule.category ?? '')
      : profile.category,
    touchedAliases: false,
    touchedCategory: false,
  };
}

/**
 * One row per active person. The log and this pull teach the name forms and
 * the category, but the owner can correct either before saving. The name rule
 * and the category rule are separate: a birthday present still goes to the
 * person's account, it just is not filed as a loan.
 */
export function PersonImportPanel({ ds, staged, onSaveRules, onRemoveRules }: PersonImportPanelProps) {
  const stagedKey = useMemo(
    () => staged.map((row) => row.description).filter(Boolean).join('\u0001'),
    [staged],
  );
  const people = useMemo(
    () => personImportProfiles(ds, stagedKey ? stagedKey.split('\u0001') : []),
    [ds.people, ds.transactions, ds.importRules, stagedKey],
  );
  const [drafts, setDrafts] = useState<Record<string, PersonDraft>>({});

  // A saved rule keeps the names and category the owner saved; detected
  // values only fill a field that has no saved rule behind it.
  useEffect(() => {
    setDrafts((current) => {
      let changed = false;
      const next = { ...current };
      for (const profile of people) {
        const detected = draftFor(profile);
        const entry = next[profile.shortName];
        if (!entry) {
          next[profile.shortName] = detected;
          changed = true;
          continue;
        }
        if (!entry.touchedAliases && entry.aliases !== detected.aliases) {
          next[profile.shortName] = { ...entry, aliases: detected.aliases };
          changed = true;
        }
        if (!entry.touchedCategory && entry.category !== detected.category) {
          next[profile.shortName] = { ...next[profile.shortName], category: detected.category };
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [people]);

  if (people.length === 0) return null;

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div>
        <strong>Send a person’s payments to their account</strong>
        <div className="muted small">
          Name forms and the category are read from your transaction log and this pull. Saving a rule moves no money:
          it only fills in the review grid, and nothing is posted until you add the rows. A person row is one row, not a
          second copy, so the running Starling balance includes it once when it is added. For a tracked person, a row
          before the balance anchor is already inside the opening balance, so only what they owe changes; a
          visibility-only person’s row still comes out of Starling.
        </div>
      </div>
      <Table head={['Person', 'Names to match', 'Category', 'Rule']}>
        {people.map((profile) => {
          const draft = drafts[profile.shortName] ?? draftFor(profile);
          const savedNameRule = profile.rule;
          const savedCategoryRule = profile.categoryRule;
          const aliases = normalisePersonAliases(draft.aliases);
          const nameProblem = personNameRuleProblem(aliases);
          const built = nameProblem ? null : buildPersonImportRules(profile, ds.importRules ?? [], {
            aliases,
            category: draft.category,
          });
          const nameRule = built?.nameRule ?? null;
          const categoryRule = built?.categoryRule ?? null;
          const wantedCategory = normaliseCategory(draft.category);
          const categoryProblem = wantedCategory && !categoryRule
            ? personCategoryRuleProblem(aliases, wantedCategory)
            : null;
          const nameSaved = Boolean(
            savedNameRule
            && nameRule
            && savedNameRule.pattern === nameRule.pattern
            && savedNameRule.enabled !== false
            && !normaliseCategory(savedNameRule.category ?? ''),
          );
          const categorySaved = wantedCategory
            ? Boolean(
              savedCategoryRule
              && categoryRule
              && savedCategoryRule.pattern === categoryRule.pattern
              && normaliseCategory(savedCategoryRule.category ?? '') === wantedCategory
              && savedCategoryRule.enabled !== false,
            )
            : !savedCategoryRule;
          const unchanged = nameSaved && categorySaved;
          const stagedCount = aliases.length === 0
            ? 0
            : staged.filter((row) => matchesPersonName(aliases, row.description)).length;
          const ruleIds = [savedNameRule?.id, savedCategoryRule?.id]
            .filter((id): id is string => Boolean(id));

          const save = () => {
            if (!nameRule) return;
            const nextRules = [nameRule, ...(categoryRule ? [categoryRule] : [])];
            const kept = new Set(nextRules.map((rule) => rule.id));
            onSaveRules(nextRules, ruleIds.filter((id) => !kept.has(id)));
          };

          return (
            <tr key={profile.shortName}>
              <td>
                <strong>{profile.shortName}</strong>
                {profile.fullName && profile.fullName !== profile.shortName && (
                  <div className="muted small">{profile.fullName}</div>
                )}
                <div className="muted small">
                  {profile.evidenceRows === 0
                    ? 'No name in the log yet'
                    : `${profile.evidenceRows} log row${profile.evidenceRows === 1 ? '' : 's'}`}
                </div>
                <div className="muted small">
                  {profile.visibilityOnly
                    ? 'Visibility only — rows still come out of Starling'
                    : 'Tracked as owed — rows also change what they owe'}
                </div>
              </td>
              <td>
                <input
                  className="input compact"
                  style={{ minWidth: 220 }}
                  value={draft.aliases}
                  placeholder={`e.g. ${profile.fullName}`}
                  aria-label={`Names for ${profile.shortName}`}
                  onChange={(event) => setDrafts((current) => ({
                    ...current,
                    [profile.shortName]: { ...draft, aliases: event.target.value, touchedAliases: true },
                  }))}
                />
                <div className="muted small">
                  {stagedCount > 0
                    ? `${stagedCount} in this pull`
                    : profile.examples[0]
                      ? `e.g. ${profile.examples[0]}`
                      : 'Comma separated'}
                </div>
              </td>
              <td>
                <input
                  className="input compact"
                  style={{ minWidth: 110 }}
                  value={draft.category}
                  placeholder="e.g. Loan"
                  aria-label={`Category for ${profile.shortName}`}
                  onChange={(event) => setDrafts((current) => ({
                    ...current,
                    [profile.shortName]: { ...draft, category: event.target.value, touchedCategory: true },
                  }))}
                />
                {categoryProblem && <div className="muted small">{categoryProblem}</div>}
              </td>
              <td>
                {nameProblem ? (
                  <span className="muted small">{nameProblem}</span>
                ) : unchanged ? (
                  <div className="rule-chips">
                    <Badge tone="green">Rule saved</Badge>
                    <button
                      className="btn ghost sm"
                      type="button"
                      aria-label={`Remove rule for ${profile.shortName}`}
                      onClick={() => onRemoveRules(ruleIds)}
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  <button
                    className="btn primary sm"
                    type="button"
                    disabled={!nameRule || (wantedCategory !== '' && !categoryRule)}
                    onClick={save}
                  >
                    {savedNameRule || savedCategoryRule ? 'Update rule' : 'Create rule'}
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      </Table>
      <div className="muted small">
        The name rule sets the account; a separate category rule sets the category only when the bank line names it.
        A birthday present still goes to the person, without being filed as a loan. Neither rule adds a row or changes
        an existing transaction; the running balance moves only when a reviewed row is added. Rows already in the grid
        can be changed one at a time in the Account column above.
      </div>
    </div>
  );
}
