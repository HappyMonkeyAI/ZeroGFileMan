import { describe, expect, it } from 'vitest';
import {
  clampSplitRatio,
  otherPaneIsListing,
  parseWorkspaceLayoutState,
  setLayout,
  setRightSlot,
  toggleMaximize,
  workspaceGridTemplate
} from '../src/shared/pane-layout.js';

describe('pane-layout', () => {
  it('clamps ratios and parses defaults', () => {
    expect(clampSplitRatio(0.05)).toBe(0.2);
    expect(clampSplitRatio(0.95)).toBe(0.8);
    expect(parseWorkspaceLayoutState(null)).toEqual({
      layout: 'split-v',
      maximized: null,
      ratio: 0.5,
      rightSlot: 'browse'
    });
  });

  it('normalises the right-slot value and clears maximize when closed', () => {
    expect(parseWorkspaceLayoutState({ rightSlot: 'preview' }).rightSlot).toBe('preview');
    expect(parseWorkspaceLayoutState({ rightSlot: 'nonsense' }).rightSlot).toBe('browse');
    expect(parseWorkspaceLayoutState({ rightSlot: 'closed', maximized: 'right' })).toEqual({
      layout: 'split-v',
      maximized: null,
      ratio: 0.5,
      rightSlot: 'closed'
    });
  });

  it('builds grid templates for vertical and horizontal splits', () => {
    expect(
      workspaceGridTemplate({ layout: 'split-v', maximized: null, ratio: 0.4, rightSlot: 'browse' })
    ).toEqual({
      columns: '40.00% 6px 60.00%',
      rows: '1fr'
    });
    expect(
      workspaceGridTemplate({ layout: 'split-h', maximized: null, ratio: 0.5, rightSlot: 'browse' })
    ).toEqual({
      columns: '1fr',
      rows: '50.00% 6px 50.00%'
    });
    expect(
      workspaceGridTemplate({ layout: 'split-v', maximized: 'left', ratio: 0.5, rightSlot: 'browse' })
    ).toEqual({
      columns: '1fr',
      rows: '1fr'
    });
  });

  it('collapses to a single cell when the right slot is closed', () => {
    expect(
      workspaceGridTemplate({ layout: 'split-v', maximized: null, ratio: 0.4, rightSlot: 'closed' })
    ).toEqual({ columns: '1fr', rows: '1fr' });
    expect(
      workspaceGridTemplate({ layout: 'split-h', maximized: null, ratio: 0.4, rightSlot: 'closed' })
    ).toEqual({ columns: '1fr', rows: '1fr' });
  });

  it('toggles maximize and clears it when changing layout', () => {
    const base = { layout: 'split-v' as const, maximized: null, ratio: 0.5, rightSlot: 'browse' as const };
    const maxed = toggleMaximize(base, 'right');
    expect(maxed.maximized).toBe('right');
    expect(toggleMaximize(maxed, 'right').maximized).toBeNull();
    expect(setLayout(maxed, 'split-h')).toEqual({
      layout: 'split-h',
      maximized: null,
      ratio: 0.5,
      rightSlot: 'browse'
    });
  });

  it('closing the right slot clears maximize and ignores later toggles', () => {
    const maxed = { layout: 'split-v' as const, maximized: 'right' as const, ratio: 0.5, rightSlot: 'browse' as const };
    const closed = setRightSlot(maxed, 'closed');
    expect(closed.rightSlot).toBe('closed');
    expect(closed.maximized).toBeNull();
    expect(toggleMaximize(closed, 'right').maximized).toBeNull();
  });

  it('knows when the opposing pane is a listing', () => {
    expect(otherPaneIsListing('left', 'browse')).toBe(true);
    expect(otherPaneIsListing('left', 'preview')).toBe(false);
    expect(otherPaneIsListing('left', 'closed')).toBe(false);
    expect(otherPaneIsListing('right', 'browse')).toBe(true);
    expect(otherPaneIsListing('right', 'preview')).toBe(true);
  });
});
