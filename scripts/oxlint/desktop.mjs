// Check references to browser globals, including window/globalThis access.
// Local bindings and unrelated object properties are outside this boundary.
function browserAccess(name, message) {
  return {
    create(context) {
      return {
        'Program:exit'() {
          const scope = context.sourceCode.scopeManager.globalScope
          // Oxlint resolves globalThis as a built-in even without browser globals.
          const globals = scope.set.get('globalThis')?.references ?? []
          for (const reference of [...scope.through, ...globals]) {
            if (!reference.isValueReference) continue
            let node = reference.identifier
            if (node.parent.type === 'UnaryExpression' && node.parent.operator === 'typeof')
              continue
            let path = node.name
            while (node.parent.type === 'MemberExpression' && node.parent.object === node) {
              node = node.parent
              path += '.' + (node.computed ? node.property.value : node.property.name)
            }
            path = path.replace(/^(window|globalThis|self)\./, '')
            if (path === name || path.startsWith(name + '.')) context.report({ node, message })
          }
        }
      }
    }
  }
}

export default {
  meta: { name: 'desktop' },
  rules: {
    'no-direct-storage': browserAccess(
      'localStorage',
      'Persist desktop state through the profile. WebView storage is scoped to a temporary origin.'
    ),
    'no-direct-channel': browserAccess(
      'BroadcastChannel',
      'Use the desktop bridge for cross-window events. Isolated WebViews can miss broadcasts.'
    ),
    'no-direct-clipboard': browserAccess(
      'navigator.clipboard',
      'Use the shared copy or editor paste path to preserve desktop clipboard handling.'
    )
  }
}
