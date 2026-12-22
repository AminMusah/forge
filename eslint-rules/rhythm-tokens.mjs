const VERTICAL = /^-?(m|mt|mb|my|mbs|mbe|p|pt|pb|py|pbs|pbe|space-y|gap-y|gap)-(.+)$/;
const VERTICAL_PROPERTY = /^\[(margin|padding|gap|row-gap)(-top|-bottom|-block|-block-start|-block-end)?:/;
const STACKS = /^(flex-col|flex-wrap|grid|inline-grid)(-|$)/;
/** em is left out: it follows the text around it, so it is a ratio, not a length. */
const LONE_LENGTH = /-\[(length:)?-?[\d.]+(px|rem)\]/i;
/** 4px. Up to here a step is a control's own inset (a pill's py-0.5), not rhythm. */
const INSET = 1;

const rhythm =
  '"{{cls}}" sets vertical spacing with a number picked on the spot. That is how pages drift apart: the model search page chose five sizes of its own (as it stood before 5233e97), and the Providers dialog put a hint 6 px under a field where the fields sat 8 px apart (as it stood before 7c13150). Use the token that names the relationship, as in gap-stack-sm, mt-stack-xs or py-page-y: stack-2xs (4, a label and its value), stack-xs (8, items in a group), stack-sm (12, blocks in a card), stack-md (16, page header and content), stack-lg (24, sections), stack-xl (40, a landing title and its content), page-y (24, above and below a page), empty-y (32, around an empty list\'s message). Build a page with <Page> and a column with <Stack> from "@/components/layout". A round or square button takes a size (size-7), not padding. If no token fits, add one to app/globals.css, lib/utils.ts and SCALE in scripts/verify/rhythm.mjs.';

const length =
  '"{{cls}}" is a one-off length. The next place that needs the same look has to copy the number, as four controls on the model search page did with rounded-[10px] (de05c3c). Use a scale step (text-sm, rounded-2xl, size-7) or a token from app/globals.css, such as rounded-control, text-composer or text-2xs. If the scale truly lacks one, name it there and in lib/utils.ts.';

/** The class without its variants and !, e.g. sm:data-[a=b]:!-mt-2 -> -mt-2. */
function utilityOf(cls) {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < cls.length; i++) {
    if (cls[i] === "[" || cls[i] === "(") depth++;
    else if (cls[i] === "]" || cls[i] === ")") depth--;
    else if (cls[i] === ":" && depth === 0) start = i + 1;
  }
  return cls.slice(start).replace(/^!|!$/g, "");
}

function isOneOffRhythm(utility, stacks) {
  if (VERTICAL_PROPERTY.test(utility)) return true;
  const [, prefix, value] = VERTICAL.exec(utility) ?? [];
  if (!prefix || (prefix === "gap" && !stacks)) return false;
  return /^[[(]/.test(value) || (/^[\d.]+$/.test(value) && Number(value) > INSET);
}

/**
 * Reads every string in the file, not only className, cn() and cva(): a class
 * list kept in a constant or a lookup table reaches the page all the same.
 */
export const rhythmTokens = {
  meta: { type: "problem", messages: { rhythm, length }, schema: [] },
  create(context) {
    const check = (node, text) => {
      const classes = text.split(/\s+/).filter(Boolean);
      const utilities = classes.map(utilityOf);
      // On a one-line row, gap only sets the space between its columns.
      const stacks = utilities.some((utility) => STACKS.test(utility));
      utilities.forEach((utility, i) => {
        const messageId = isOneOffRhythm(utility, stacks) ? "rhythm" : LONE_LENGTH.test(utility) ? "length" : null;
        if (messageId) context.report({ node, messageId, data: { cls: classes[i] } });
      });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateLiteral(node) {
        check(node, node.quasis.map((quasi) => quasi.value.cooked ?? "").join(" "));
      },
    };
  },
};
