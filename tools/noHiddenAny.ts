import { AST_NODE_TYPES, ESLintUtils } from '@typescript-eslint/utils'
import type { TSESTree } from '@typescript-eslint/utils'
import ts from 'typescript'

/** What our own code fills. Types of a library may hold an any that never reaches us. */
const CONTAINERS = new Set([
  'Array',
  'ReadonlyArray',
  'Promise',
  'Map',
  'ReadonlyMap',
  'Set',
  'ReadonlySet',
])
const isAny = (type: ts.Type) => (type.flags & ts.TypeFlags.Any) !== 0

/** `any`, also inside a list, a promise or a map: any[], Promise<any>, Map<string, any>. */
function holdsAny(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (isAny(type)) return true
  if (type.isUnionOrIntersection()) return type.types.some((part) => holdsAny(part, checker))
  // The types of a tuple have no name of their own.
  const isContainer = checker.isTupleType(type) || CONTAINERS.has(type.getSymbol()?.name ?? '')
  if (!isContainer) return false
  return checker
    .getTypeArguments(type as ts.TypeReference)
    .some((part) => part !== type && holdsAny(part, checker))
}

/** Every name that a variable, a parameter or a pattern introduces. */
function namesIn(pattern: TSESTree.Node | null): TSESTree.Identifier[] {
  if (!pattern) return []
  if (pattern.type === AST_NODE_TYPES.Identifier) return [pattern]
  if (pattern.type === AST_NODE_TYPES.ArrayPattern) return pattern.elements.flatMap(namesIn)
  if (pattern.type === AST_NODE_TYPES.ObjectPattern) return pattern.properties.flatMap(namesIn)
  if (pattern.type === AST_NODE_TYPES.Property) return namesIn(pattern.value)
  if (pattern.type === AST_NODE_TYPES.AssignmentPattern) return namesIn(pattern.left)
  if (pattern.type === AST_NODE_TYPES.RestElement) return namesIn(pattern.argument)
  if (pattern.type === AST_NODE_TYPES.TSParameterProperty) return namesIn(pattern.parameter)
  return []
}

/**
 * Refuses a variable whose type is `any`, also when nobody wrote it: TypeScript gives it silently to
 * what comes out of `Array.isArray` or of a library without types.
 */
export const noHiddenAny = ESLintUtils.RuleCreator.withoutDocs({
  meta: {
    type: 'problem',
    schema: [],
    defaultOptions: [],
    messages: { any: '"{{name}}" has the type any. Give it a real type, or unknown and check it.' },
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    const check = (pattern: TSESTree.Node | null) => {
      for (const name of namesIn(pattern))
        if (holdsAny(services.getTypeAtLocation(name), checker))
          context.report({ node: name, messageId: 'any', data: { name: name.name } })
    }
    const checkParameters = ({ params }: { params: TSESTree.Parameter[] }) => params.forEach(check)
    return {
      VariableDeclarator: ({ id }) => check(id),
      CatchClause: ({ param }) => check(param),
      FunctionDeclaration: checkParameters,
      FunctionExpression: checkParameters,
      ArrowFunctionExpression: checkParameters,
    }
  },
})
