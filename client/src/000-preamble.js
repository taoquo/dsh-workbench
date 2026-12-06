/**
 * Workbench — browser half.
 *
 * One full-page global panel (`main` key `workbench`) plus one sidebar entry.
 * All state lives on the server; this module is a thin control plane over the
 * `/workbench/api` command/query routes so the UI, the model tools, and curl
 * exercise exactly the same domain rules.
 */
window.__ModuleLoader__.load({
  id: 'dsh-workbench',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'workbench'
    const PANEL_ID = 'workbench'
    const API = '/workbench/api'

    // Mirrors TRANSITIONS in src/domain/state-machine.js one-for-one. The board
    // only renders eight columns, but a card's move menu and every drop target
    // are gated on this full table so no destination the server would reject is
    // ever offered here.
    const BOARD_TRANSITIONS = Object.freeze({
      draft: ['ready', 'canceled'],
      ready: ['queued', 'draft', 'canceled'],
      queued: ['in_progress', 'ready', 'canceled'],
      in_progress: ['awaiting_input', 'awaiting_review', 'blocked', 'canceled'],
      awaiting_input: ['in_progress', 'blocked', 'canceled'],
      awaiting_review: ['completed', 'in_progress', 'blocked', 'canceled'],
      blocked: ['queued', 'ready', 'in_progress', 'canceled'],
      completed: ['archived'],
      canceled: ['archived'],
      archived: [],
    })

