import test from 'node:test';
import assert from 'node:assert/strict';
import { createNavigationState } from '../src/navigation.mjs';

test('desktop starts expanded, toggles both ways and ignores route-only mobile closes', () => {
  const state = createNavigationState(false);
  assert.equal(state.getState().open, true);
  assert.equal(state.toggle().open, false);
  assert.equal(state.toggle().open, true);
  assert.equal(state.closeMobile().open, true);
  assert.equal(state.setOpen(false).desktopOpen, false);
  assert.equal(state.closeMobile().desktopOpen, false);
});

test('mobile starts closed and repeated toggle opens then closes', () => {
  const state = createNavigationState(true);
  assert.equal(state.getState().open, false);
  assert.equal(state.toggle().open, true);
  assert.equal(state.toggle().open, false);
  state.setOpen(true);
  assert.equal(state.closeMobile().open, false);
});

test('resize closes the mobile overlay and preserves the desktop preference', () => {
  const state = createNavigationState(false);
  state.setOpen(false);
  assert.deepEqual(state.setMobile(true), { mobile:true, open:false, desktopOpen:false, mobileOpen:false });
  state.setOpen(true);
  assert.equal(state.getState().open, true);
  assert.deepEqual(state.setMobile(false), { mobile:false, open:false, desktopOpen:false, mobileOpen:false });
  state.setOpen(true);
  assert.equal(state.setMobile(true).open, false);
  assert.equal(state.setMobile(false).open, true);
});

test('resizing within the same layout does not silently change current visibility', () => {
  const state = createNavigationState(true);
  state.setOpen(true);
  assert.equal(state.setMobile(true).open, true);
  state.setMobile(false);
  state.setOpen(false);
  assert.equal(state.setMobile(false).open, false);
});
