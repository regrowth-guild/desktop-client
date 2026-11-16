// Which panel the window shows for an AppState. Pure, so it can be tested without a DOM.
//
//  - loading:      no state yet
//  - starting:     not linked, nothing to do yet
//  - sign-in:      not linked (signed out, signing in, or a sign-in failure)
//  - folder-setup: the needs-setup status only
//  - pending:      linked, no folder known, not needs-setup: the targets have not loaded (still fetching, offline,
//                  forbidden or refused). Shows the status and a Sync now button (F1), never an endless spinner.
//  - status:       linked with a folder
export function viewFor(state) {
  if (!state) return 'loading'
  if (!state.linked) {
    return state.status === 'starting' && !state.signingIn && !state.signInError ? 'starting' : 'sign-in'
  }
  if (state.status === 'needs-setup') return 'folder-setup'
  if (state.wowFolder === null) return 'pending'
  return 'status'
}

// The path override field (M7, M11). The placeholder starts with the target's own game folder when the
// server sent a usable one.
const OVERRIDE_TAIL = 'WTF\\Account\\*\\SavedVariables\\Guild_Roster_Manager.lua'

export function overridePlaceholder(clientFolder) {
  const usable = typeof clientFolder === 'string' && clientFolder !== '' && !/[\\/]/.test(clientFolder)
  return `${usable ? clientFolder : '_classic_'}\\${OVERRIDE_TAIL}`
}

export const OVERRIDE_HELP =
  'Inside your World of Warcraft folder, ending in WTF\\Account\\<account>\\SavedVariables\\Guild_Roster_Manager.lua, where <account> is one account folder name or * for every account. Leave empty to use the default.'
