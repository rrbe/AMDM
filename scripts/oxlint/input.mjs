function literal(attribute) {
  const value = attribute?.value
  const expression = value?.type === 'JSXExpressionContainer' ? value.expression : value
  return expression?.type === 'Literal' ? expression.value : undefined
}

function property(object, key) {
  return object?.properties?.findLast(
    (item) => !item.computed && (item.key?.name === key || item.key?.value === key)
  )?.value
}

const noSpellcheck = {
  create(context) {
    return {
      JSXAttribute(node) {
        if (node.name.name?.toLowerCase?.() !== 'spellcheck') return
        if (![false, 'false'].includes(literal(node))) {
          context.report({
            node,
            message: 'Use spellCheck={false} or inherit the document setting.'
          })
        }
      },
      NewExpression(node) {
        if (node.callee.name !== 'BrowserWindow') return
        const preferences = property(node.arguments[0], 'webPreferences')
        if (property(preferences, 'spellcheck')?.value !== false) {
          context.report({
            node,
            message: 'Set webPreferences.spellcheck to false on BrowserWindow.'
          })
        }
      }
    }
  }
}

const nonTextTypes = new Set([
  'button',
  'checkbox',
  'color',
  'date',
  'datetime-local',
  'file',
  'hidden',
  'image',
  'month',
  'number',
  'radio',
  'range',
  'reset',
  'submit',
  'time',
  'week'
])

const noAutocorrect = {
  create(context) {
    return {
      JSXOpeningElement(node) {
        const tag = node.name.name
        const setting = node.attributes.find(
          (attr) => attr.name?.name?.toLowerCase?.() === 'autocorrect'
        )
        if (!setting) {
          if (tag === 'input') {
            const type = literal(node.attributes.find((attr) => attr.name?.name === 'type'))
            if (typeof type === 'string' && nonTextTypes.has(type.toLowerCase())) return
          } else if (tag !== 'textarea' && tag !== 'BaseInput') return
        }
        if (literal(setting) !== 'off') {
          context.report({
            node: setting ?? node.name,
            message: 'Set autoCorrect="off" on text inputs.'
          })
        }
      }
    }
  }
}

export default {
  meta: { name: 'amdm' },
  rules: { 'no-spellcheck': noSpellcheck, 'no-autocorrect': noAutocorrect }
}
