import { describe, it, expect } from 'vitest'
import { initialAppState, reduceAppState } from '../main/appState.js'
import { OVERRIDE_HELP, overridePlaceholder, viewFor } from './view.js'

const linked = (extra = {}) => ({ ...reduceAppState(initialAppState, { type: 'linked' }), ...extra })

describe('viewFor', () => {
  it('chooses_loading_starting_and_sign_in', () => {
    expect(viewFor(null)).toBe('loading')
    expect(viewFor(initialAppState)).toBe('starting')
    expect(viewFor({ ...initialAppState, status: 'signed-out' })).toBe('sign-in')
    expect(viewFor({ ...initialAppState, signingIn: true })).toBe('sign-in')
    expect(viewFor({ ...initialAppState, signInError: 'config' })).toBe('sign-in')
  })

  it('shows_folder_setup_only_for_needs_setup', () => {
    expect(viewFor(linked({ status: 'needs-setup', wowFolder: null }))).toBe('folder-setup')
  })

  it('a_forbidden_or_offline_start_up_gets_a_view_with_sync_now_not_a_spinner', () => {
    // F1: the targets never loaded, so no folder is known, but the status is not needs-setup.
    expect(viewFor(linked({ status: 'warning', message: 'Your regrowth.gg account cannot upload GRM data.', wowFolder: null }))).toBe('pending')
    expect(viewFor(linked({ status: 'idle', message: 'regrowth.gg could not be reached.', wowFolder: null }))).toBe('pending')
    expect(viewFor(linked({ wowFolder: null }))).toBe('pending')
  })

  it('shows_the_status_view_with_a_folder', () => {
    expect(viewFor(linked({ wowFolder: '/wow' }))).toBe('status')
    expect(viewFor(linked({ wowFolder: '/wow', status: 'warning' }))).toBe('status')
  })
})

describe('override hint', () => {
  it('builds_the_placeholder_from_the_targets_client_folder', () => {
    expect(overridePlaceholder('_anniversary_')).toBe('_anniversary_\\WTF\\Account\\*\\SavedVariables\\Guild_Roster_Manager.lua')
    expect(overridePlaceholder('_forever_')).toBe('_forever_\\WTF\\Account\\*\\SavedVariables\\Guild_Roster_Manager.lua')
  })
  it('falls_back_to_a_generic_game_folder_without_a_usable_client_folder', () => {
    for (const bad of [null, undefined, '', 'a\\b', 'a/b', 42]) {
      expect(overridePlaceholder(bad)).toBe('_classic_\\WTF\\Account\\*\\SavedVariables\\Guild_Roster_Manager.lua')
    }
  })
  it('says_that_an_account_folder_name_or_a_wildcard_is_accepted', () => {
    expect(OVERRIDE_HELP).toMatch(/account folder name or \*/)
    expect(OVERRIDE_HELP).toMatch(/Leave empty to use the default/)
  })
})
