import { useState } from 'react';
import type { ViewProps } from '../types';
import { Badge, Section, Table } from '../components';
import { NavIcon } from '../navIcons';
import {
  LOGIN_SECTIONS,
  readHiddenLoginSections,
  writeHiddenLoginSections,
  type LoginSection,
} from '../loginLayout';
import {
  NAV_GROUPS,
  defaultNavItems,
  effectiveGroup,
  isPinnedItem,
  navLayout,
  type NavGroup,
} from '../nav';

const MOVABLE_GROUPS = NAV_GROUPS;

export function MenuLayoutSection({ ds, update, notify }: Pick<ViewProps, 'ds' | 'update' | 'notify'>) {
  const layout = navLayout(ds);
  const hidden = layout.hidden ?? [];
  const items = defaultNavItems(ds);
  const movable = items.filter((item) => !isPinnedItem(item));
  const hiddenCount = movable.filter((item) => hidden.includes(item.id)).length;
  const movedCount = movable.filter((item) => effectiveGroup(item, layout) !== item.group).length;
  const [loginHidden, setLoginHidden] = useState<LoginSection[]>(readHiddenLoginSections);

  const toggleLoginSection = (id: LoginSection) => {
    const next = loginHidden.includes(id)
      ? loginHidden.filter((entry) => entry !== id)
      : [...loginHidden, id];
    if (!writeHiddenLoginSections(next)) {
      notify('The sign-in page layout could not be saved on this device');
      return;
    }
    setLoginHidden(next);
    const label = LOGIN_SECTIONS.find((section) => section.id === id)?.label ?? 'That part';
    notify(next.includes(id) ? `${label} hidden on the sign-in page` : `${label} shown on the sign-in page`);
  };

  const toggleVisible = (id: string) => {
    if (isPinnedItem({ id })) return;
    update((dataset) => {
      const current = dataset.settings.navLayout?.hidden ?? [];
      const next = current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id];
      dataset.settings.navLayout = { ...dataset.settings.navLayout, hidden: next };
    });
  };

  const move = (id: string, target: NavGroup) => {
    if (isPinnedItem({ id })) return;
    update((dataset) => {
      const item = defaultNavItems(dataset).find((entry) => entry.id === id);
      const groups = { ...(dataset.settings.navLayout?.groups ?? {}) };
      if (!item || target === item.group) delete groups[id];
      else groups[id] = target;
      dataset.settings.navLayout = { ...dataset.settings.navLayout, groups };
    });
  };

  const showAll = () => {
    update((dataset) => {
      dataset.settings.navLayout = { ...dataset.settings.navLayout, hidden: [] };
    });
    writeHiddenLoginSections([]);
    setLoginHidden([]);
    notify('Every menu item and sign-in page part is visible again');
  };

  const reset = () => {
    if (!confirm('Reset the layout? Every menu item returns to its default section and becomes visible, and the sign-in page shows every part again. Settings stays where it is.')) return;
    update((dataset) => {
      delete dataset.settings.navLayout;
    });
    writeHiddenLoginSections([]);
    setLoginHidden([]);
    notify('Sidebar and sign-in page layout reset');
  };

  return (
    <Section
      title="Menu layout"
      sub="Choose what appears in the sidebar, which section it sits in, and what the sign-in page offers."
      actions={<Badge tone={hiddenCount || movedCount || loginHidden.length ? 'amber' : 'green'}>{hiddenCount + movedCount + loginHidden.length ? `${hiddenCount + movedCount + loginHidden.length} hidden · ${movedCount} moved` : 'Default layout'}</Badge>}
    >
      <div className="toolbar">
        <span className="muted small">
          Show all and Reset layout apply to both lists below.
        </span>
        <div className="toolbar-spacer" />
        <button className="btn ghost sm" onClick={showAll} disabled={hiddenCount === 0 && loginHidden.length === 0}>Show all</button>
        <button className="btn ghost sm" onClick={reset} disabled={hiddenCount === 0 && movedCount === 0 && loginHidden.length === 0}>Reset layout</button>
      </div>

      {/* The sign-in page renders before any budget loads, so these are saved on
          this device rather than in the dataset. */}
      <div className="toolbar" style={{ borderBottom: 0 }}>
        <strong className="small">Sign-in page</strong>
        <span className="muted small">Saved on this device; it is read before any budget loads, so it does not sync.</span>
      </div>
      <Table head={['Part', 'Shown', 'What it hides']}>
        {LOGIN_SECTIONS.map((section) => (
          <tr key={section.id}>
            <td><strong>{section.label}</strong></td>
            <td>
              <input
                type="checkbox"
                checked={!loginHidden.includes(section.id)}
                onChange={() => toggleLoginSection(section.id)}
                aria-label={`Show ${section.label} on the sign-in page`}
              />
            </td>
            <td className="muted small">{section.detail}</td>
          </tr>
        ))}
      </Table>

      <div className="toolbar" style={{ borderTop: '1px solid var(--line)', borderBottom: 0 }}>
        <strong className="small">Sidebar</strong>
        <span className="muted small">
          Hidden items are also removed from the Ctrl+K palette. Moving an item keeps its place in the new section.
        </span>
      </div>

      <Table head={['Item', 'Section', 'Visible', 'Show under']}>
        {movable.map((item) => {
          const group = effectiveGroup(item, layout);
          return (
            <tr key={item.id}>
              <td>
                <strong><span className="nav-icon" aria-hidden><NavIcon name={item.id} /></span> {item.label}</strong>
                {group !== item.group && <div className="muted small">Moved from {item.group}</div>}
              </td>
              <td><Badge tone="neutral">{group}</Badge></td>
              <td>
                <input
                  type="checkbox"
                  checked={!hidden.includes(item.id)}
                  onChange={() => toggleVisible(item.id)}
                  aria-label={`Show ${item.label} in the sidebar`}
                />
              </td>
              <td>
                <select
                  className="select"
                  aria-label={`Section for ${item.label}`}
                  value={group}
                  onChange={(event) => move(item.id, event.target.value as NavGroup)}
                >
                  {MOVABLE_GROUPS.map((option) => <option key={option} value={option}>{option}</option>)}
                </select>
              </td>
            </tr>
          );
        })}
      </Table>

    </Section>
  );
}
