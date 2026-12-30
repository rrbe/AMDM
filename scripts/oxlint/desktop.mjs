// Check references to browser globals, including window/globalThis access.
// Local bindings and unrelated object properties are outside this boundary.
function browserAccess(matches, message) {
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
            if (matches(path, node)) context.report({ node, message })
          }
        }
      }
    }
  }
}

function checkText(context, node) {
  if (!node) return
  if (node.type === 'ArrayExpression') {
    for (const element of node.elements) checkText(context, element)
  } else if (node.type === 'BinaryExpression' && node.operator === '+') {
    checkText(context, node.left)
    checkText(context, node.right)
  } else if (node.type === 'ConditionalExpression') {
    checkText(context, node.consequent)
    checkText(context, node.alternate)
  } else if (
    (node.type === 'Literal' &&
      typeof node.value === 'string' &&
      node.value &&
      node.value !== 'AMDM') ||
    (node.type === 'TemplateLiteral' && node.quasis.some((part) => part.value.raw.trim())) ||
    (node.type === 'JSXText' && node.value.trim())
  ) {
    context.report({ node, message: 'Use localized native UI strings.' })
  }
}

export default {
  meta: { name: 'desktop' },
  rules: {
    'no-global-keydown': browserAccess((path, node) => {
      if (/^(?:document(?:\.body)?\.)?onkeydown$/.test(path)) {
        const assignment = node.parent
        return (
          assignment.type === 'AssignmentExpression' &&
          assignment.left === node &&
          !(assignment.right.type === 'Literal' && assignment.right.value === null)
        )
      }
      if (!/^(?:document(?:\.body)?\.)?addEventListener$/.test(path)) return false
      const call = node.parent
      if (call.type !== 'CallExpression' || call.callee !== node) return false
      const event = call.arguments[0]
      return (
        event?.value === 'keydown' ||
        (event?.type === 'TemplateLiteral' &&
          event.expressions.length === 0 &&
          event.quasis[0].value.cooked === 'keydown')
      )
    }, 'Register global keydown handlers with listenGlobalKeydown and return its cleanup.'),
    'no-hardcoded-native-text': {
      create(context) {
        return {
          Property(node) {
            const key = node.key.name ?? node.key.value
            if (
              ['title', 'label', 'description', 'message', 'detail', 'buttons'].includes(key) ||
              (key === 'name' && node.parent.properties.some((p) => p.key?.name === 'extensions'))
            )
              checkText(context, node.value)
          },
          JSXAttribute(node) {
            if (node.name.name === 'title') checkText(context, node.value?.expression ?? node.value)
          },
          JSXElement(node) {
            if (node.openingElement.name.name === 'Text')
              for (const child of node.children) checkText(context, child.expression ?? child)
          }
        }
      }
    },
    'no-direct-storage': browserAccess(
      (path) => path === 'localStorage' || path.startsWith('localStorage.'),
      'Persist desktop state through the profile. WebView storage is scoped to a temporary origin.'
    ),
    'no-direct-channel': browserAccess(
      (path) => path === 'BroadcastChannel' || path.startsWith('BroadcastChannel.'),
      'Use the desktop bridge for cross-window events. Isolated WebViews can miss broadcasts.'
    ),
    'no-direct-clipboard': browserAccess(
      (path) => path === 'navigator.clipboard' || path.startsWith('navigator.clipboard.'),
      'Use the shared copy or editor paste path to preserve desktop clipboard handling.'
    )
  }
}
