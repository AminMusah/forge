export function restricted({ selector, message }) {
  return {
    meta: {
      type: "problem",
      messages: { restricted: message },
      schema: [],
    },
    create(context) {
      return {
        [selector](node) {
          context.report({ node, messageId: "restricted" });
        },
      };
    },
  };
}
