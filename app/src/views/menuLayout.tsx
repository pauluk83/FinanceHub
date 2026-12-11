import { useState } from 'react';
import type { ViewProps } from '../types';
import { Badge, Field, Section, Table } from '../components';
import { NavIcon } from '../navIcons';
import {
  LOGIN_SECTIONS,
  readHiddenLoginSections,
  writeHiddenLoginSections,
  type LoginSection,
} from '../loginLayout';
import {
  NAV_GROUPS,
  PHONE_TAB_LIMIT,
  defaultNavItems,
  effectiveGroup,
  isPinnedItem,
  navLayout,
  orderRank,
  phoneTabSelection,
  type NavGroup,
} from '../nav';

const MOVABLE_GROUPS = NAV_GROUPS;

export function MenuLayoutSection({ ds, update, notify, bridgeMode, setBridgeMode }: Pick<ViewProps, 'ds' | 'update' | 'notify' | 'bridgeMode' | 'setBridgeMode'>) {
  const layout = navLayout(ds);
  const hidden = layout.hidden ?? [];
  const items = defaultNavItems(ds);
  const movable = items.filter((item) => !isPinnedItem(item));
  // The saved order leads and the stable sort leaves unnamed items in their
  // default place, so this list is the sidebar's own order.
  const rank = orderRank(layout);
  const ordered = [...movable].sort((a, b) => rank(a.id) - rank(b.id));
  const sectionOf = (id: string) => {
    const item = ordered.find((entry) => entry.id === id);
    if (!item) return [];
    const group = effectiveGroup(item, layout);
    return ordered.filter((entry) => effectiveGroup(entry, layout) === group);
  };
  const hiddenCount = movable.filter((item) => hidden.includes(item.id)).length;
  const movedCount = movable.filter((item) => effectiveGroup(item, layout) !== item.group).length;
  const phoneTabs = phoneTabSelection(ds);
  // Compare with the default layout, not with "was anything ever saved", so a
  // row moved back, or a bar cleared to its first four, reads as the default.
  const defaultTabs = phoneTabSelection({ ...ds, settings: { ...ds.settings, navLayout: undefined } });
  const orderChanged = ordered.map((item) => item.id).join('|') !== movable.map((item) => item.id).join('|');
  const tabsChanged = phoneTabs.join('|') !== defaultTabs.slice(0, PHONE_TAB_LIMIT).join('|');
  const changes = hiddenCount + movedCount + (orderChanged ? 1 : 0) + (tabsChanged ? 1 : 0);
  const tabChoices = ordered.filter((item) => !hidden.includes(item.id));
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

  /**
   * Step one item past its neighbour in the same section. The whole order is
   * saved, so the sections the buttons are not touching keep their places.
   */
  const reorder = (id: string, delta: -1 | 1) => {
    update((dataset) => {
      const current = navLayout(dataset);
      const rankNow = orderRank(current);
      const list = defaultNavItems(dataset)
        .filter((item) => !isPinnedItem(item))
        .sort((a, b) => rankNow(a.id) - rankNow(b.id));
      const item = list.find((entry) => entry.id === id);
      if (!item) return;
      const group = effectiveGroup(item, current);
      const section = list.filter((entry) => effectiveGroup(entry, current) === group);
      const at = section.findIndex((entry) => entry.id === id);
      const neighbour = section[at + delta];
      if (!neighbour) return;
      const ids = list.map((entry) => entry.id);
      const from = ids.indexOf(id);
      const to = ids.indexOf(neighbour.id);
      [ids[from], ids[to]] = [ids[to], ids[from]];
      dataset.settings.navLayout = { ...current, order: ids };
    });
  };

  /**
   * Put one section in a slot of the phone bar. A section already on another
   * slot swaps places with this one, so the bar keeps its four labels.
   */
  const setPhoneTab = (slot: number, id: string) => {
    update((dataset) => {
      const slots = phoneTabSelection(dataset).slice(0, PHONE_TAB_LIMIT);
      while (slots.length < PHONE_TAB_LIMIT) slots.push('');
      if (id) {
        const already = slots.indexOf(id);
        if (already >= 0 && already !== slot) slots[already] = slots[slot];
      }
      slots[slot] = id;
      // Keep the slots in place: the empty ones before the last filled slot are
      // what hold each section on its chosen place in the bar.
      const lastFilled = slots.reduce((last, entry, at) => (entry ? at : last), -1);
      const trimmed = slots.slice(0, lastFilled + 1);
      dataset.settings.navLayout = { ...dataset.settings.navLayout, phoneTabs: trimmed };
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
    if (!confirm('Reset the layout? Every menu item returns to its default section and order and becomes visible, the phone bar returns to its first four sections, and the sign-in page shows every part again. Settings stays where it is.')) return;
    update((dataset) => {
      delete dataset.settings.navLayout;
    });
    writeHiddenLoginSections([]);
    setLoginHidden([]);
    notify('Sidebar, phone bar and sign-in page layout reset');
  };

  return (
    <Section
      title="Menu layout"
      sub="Choose what appears in the sidebar, which section it sits in and its order, what the phone's bottom bar holds, and what the sign-in page offers."
      actions={<Badge tone={changes || loginHidden.length ? 'amber' : 'green'}>{changes + loginHidden.length ? `${changes + loginHidden.length} change${changes + loginHidden.length === 1 ? '' : 's'}` : 'Default layout'}</Badge>}
    >
      <div className="toolbar">
        <span className="muted small">
          Show all clears the hidden items. Reset layout restores every default below.
        </span>
        <div className="toolbar-spacer" />
        <button className="btn ghost sm" onClick={showAll} disabled={hiddenCount === 0 && loginHidden.length === 0}>Show all</button>
        <button className="btn ghost sm" onClick={reset} disabled={changes === 0 && loginHidden.length === 0}>Reset layout</button>
      </div>

      {/* The interface is a device preference, not budget data: it changes the
          shell and the way pages are reached, never a figure. */}
      <div className="toolbar" style={{ borderBottom: 0 }}>
        <strong className="small">Interface</strong>
        <span className="muted small">
          The bridge is the futuristic test layout: a sector console, a station map and a telemetry panel
          instead of the sidebar and the phone tab bar. A sideways swipe moves through the open sector.
        </span>
      </div>
      <div className="inline-form" style={{ borderTop: 0 }}>
        <Field label="Bridge interface" hint="Saved on this device. Switch back at any time.">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 34 }}>
            <input
              type="checkbox"
              checked={Boolean(bridgeMode)}
              onChange={(event) => setBridgeMode?.(event.target.checked)}
            />
            <span>{bridgeMode ? 'On — bridge console' : 'Off — standard layout'}</span>
          </label>
        </Field>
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
          Hidden items are also removed from the Ctrl+K palette. The arrows set the order inside a section.
        </span>
      </div>

      <Table head={['Item', 'Section', 'Visible', 'Show under', 'Order']}>
        {ordered.map((item) => {
          const group = effectiveGroup(item, layout);
          const section = sectionOf(item.id);
          const at = section.findIndex((entry) => entry.id === item.id);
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
              <td>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    className="btn ghost sm"
                    type="button"
                    onClick={() => reorder(item.id, -1)}
                    disabled={at <= 0}
                    aria-label={`Move ${item.label} up`}
                  >↑</button>
                  <button
                    className="btn ghost sm"
                    type="button"
                    onClick={() => reorder(item.id, 1)}
                    disabled={at < 0 || at >= section.length - 1}
                    aria-label={`Move ${item.label} down`}
                  >↓</button>
                </div>
              </td>
            </tr>
          );
        })}
      </Table>

      <div className="toolbar" style={{ borderTop: '1px solid var(--line)', borderBottom: 0 }}>
        <strong className="small">Phone tab bar</strong>
        <span className="muted small">
          The labels along the bottom of the iPhone app, in this order. Leave a slot empty to keep that page in More.
        </span>
      </div>
      <div className="inline-form" style={{ borderTop: 0 }}>
        {Array.from({ length: PHONE_TAB_LIMIT }, (_, slot) => (
          <Field key={String(slot)} label={`Slot ${slot + 1}`}>
            <select
              className="select"
              aria-label={`Phone tab ${slot + 1}`}
              value={phoneTabs[slot] ?? ''}
              onChange={(event) => setPhoneTab(slot, event.target.value)}
            >
              <option value="">Empty</option>
              {tabChoices.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
            </select>
          </Field>
        ))}
      </div>

    </Section>
  );
}
