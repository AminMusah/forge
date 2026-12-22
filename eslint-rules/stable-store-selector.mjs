const STORE_HOOK = /^use[A-Z]\w*Store$/;
const ALLOCATES = new Set(["filter", "map", "flatMap", "flat", "slice", "concat", "toSorted", "toReversed", "toSpliced", "with"]);
const OBJECT_LISTS = new Set(["keys", "values", "entries", "fromEntries", "assign"]);

const message =
  "This subscription re-renders the component on updates it doesn't read. A streamed token replaces state.chats and the chat inside it, and an array or object built in a selector never equals the last one, so the sidebar rendered on every token (82a1469). Select the exact field: useSomeStore((s) => s.field). For chats, use useChatList() (every chat without its messages) or useChatMessages(chatId) from \"@/hooks/use-chat-store\". Wrap a list of strings or numbers in useShallow; a list of new objects still never compares equal.";

const unwrap = (node) => {
  while (node && /^(ChainExpression|TSAsExpression|TSNonNullExpression|TSSatisfiesExpression)$/.test(node.type)) node = node.expression;
  return node;
};
const isFunction = (node) => /^(ArrowFunctionExpression|FunctionExpression)$/.test(node?.type);
const method = (node) =>
  node?.type === "CallExpression" && unwrap(node.callee).type === "MemberExpression" ? unwrap(node.callee) : null;

/** Every expression the function can return, looking through ?:, ??, || and &&. */
function results(fn, visitorKeys) {
  if (fn.body.type !== "BlockStatement") return branches(fn.body);
  const found = [];
  const visit = (node) => {
    if (node.type === "ReturnStatement" && node.argument) found.push(...branches(node.argument));
    if (isFunction(node) || node.type === "FunctionDeclaration") return;
    for (const key of visitorKeys[node.type] ?? []) for (const child of [node[key]].flat()) if (child) visit(child);
  };
  visit(fn.body);
  return found;
}

function branches(expression) {
  const node = unwrap(expression);
  if (node.type === "ConditionalExpression") return [...branches(node.consequent), ...branches(node.alternate)];
  if (node.type === "LogicalExpression") return [...branches(node.left), ...branches(node.right)];
  return [node];
}

const isLiteral = (node) => /^(ObjectExpression|ArrayExpression|NewExpression)$/.test(node.type);

function allocates(node) {
  if (isLiteral(node)) return true;
  const callee = method(node);
  if (!callee) return false;
  return ALLOCATES.has(callee.property.name) || (callee.object.name === "Object" && OBJECT_LISTS.has(callee.property.name));
}

/** state.chats, or one whole chat found in it. */
function readsChats(node) {
  const callee = method(node);
  if (callee) return /^(find|findLast|at)$/.test(callee.property.name) && readsChats(unwrap(callee.object));
  return node.type === "MemberExpression" && node.property.name === "chats";
}

export const stableStoreSelector = {
  meta: { type: "problem", messages: { unstable: message }, schema: [] },
  create(context) {
    const { visitorKeys } = context.sourceCode;
    const listsObjects = (node) => {
      const callee = method(node);
      const project = node.arguments?.[0];
      return (
        /^(map|flatMap)$/.test(callee?.property.name) &&
        isFunction(project) &&
        results(project, visitorKeys).some(isLiteral)
      );
    };
    return {
      CallExpression(node) {
        if (node.callee.type !== "Identifier" || !STORE_HOOK.test(node.callee.name)) return;
        const report = () => context.report({ node, messageId: "unstable" });
        if (node.arguments.length === 0) return report();
        let selector = node.arguments[0];
        const shallow = selector.type === "CallExpression" && selector.callee.name === "useShallow";
        if (shallow) selector = selector.arguments[0];
        if (!isFunction(selector)) return;
        const returned = results(selector, visitorKeys);
        if (returned.some(shallow ? listsObjects : allocates)) return report();
        if (node.callee.name === "useChatStore" && returned.some(readsChats)) report();
      },
    };
  },
};
