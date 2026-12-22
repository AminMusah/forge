"use client";

import * as React from "react";
import { Check, Copy, DocumentText2, Refresh } from "reicon-react";
import { ThinkingOrb } from "thinking-orbs";

import { ConversationRail } from "@/components/chat/conversation-rail";
import { Markdown } from "@/components/chat/markdown";
import { Stack } from "@/components/layout";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { IconSwap } from "@/components/ui/icon-swap";
import { useModelLoadStore } from "@/hooks/use-model-load-store";
import { Message, MessageContent } from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "@/components/ui/reasoning";
import { formatTextSize } from "@/lib/attachments";
import type { ChatMessage } from "@/lib/types";

interface MessageListProps {
  messages: ChatMessage[];
  /** Id of the message currently streaming, if any. */
  streamingId?: string;
  onRegenerate?: () => void;
}

interface MessageRowProps {
  message: ChatMessage;
  isStreaming: boolean;
  /** Shown under the last assistant message, once it has settled. */
  onRegenerate?: () => void;
}

/**
 * What a reply shows before its first token. For a browser model that's the
 * download/compile progress — transient state, deliberately not part of the
 * transcript.
 */
function PendingStatus() {
  const status = useModelLoadStore((state) => state.status);

  // `status` is set only while weights download / compile ("working"); once it
  // clears the model is loaded and generating the reply ("solving"). The orb
  // carries the motion, so the caption no longer pulses — a second animation
  // saying the same thing (cf. the reasoning trigger's comment).
  return (
    <div className="flex items-center gap-3" role="status">
      <ThinkingOrb
        state={status ? "working" : "solving"}
        size={20}
        aria-hidden
      />
      <span className="text-muted-foreground">{status ?? "Thinking…"}</span>
    </div>
  );
}

function MessageActions({
  content,
  onRegenerate,
}: {
  content: string;
  onRegenerate?: () => void;
}) {
  const [copied, setCopied] = React.useState(false);
  const resetTimer = React.useRef<ReturnType<typeof setTimeout>>(undefined);

  React.useEffect(() => () => clearTimeout(resetTimer.current), []);

  const copy = async () => {
    await navigator.clipboard.writeText(content);
    setCopied(true);
    // Restart the window on every copy: a timer left over from the previous one
    // would clear the checkmark early and deny a copy that did happen.
    clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setCopied(false), 2000);
  };

  // Only hidden where hover exists — on touch there is no hover, so the
  // actions stay visible rather than being unreachable.
  return (
    <div className="flex items-center gap-1 transition-opacity duration-150 ease-out focus-within:opacity-100 can-hover:opacity-0 can-hover:group-hover/message-row:opacity-100">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Copy message"
        onClick={() => void copy()}
      >
        <IconSwap showing={copied} on={<Check />} off={<Copy />} />
      </Button>
      {onRegenerate && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Regenerate reply"
          onClick={onRegenerate}
        >
          <Refresh />
        </Button>
      )}
    </div>
  );
}

/**
 * Memoized so a token arriving in the streaming message doesn't re-parse the
 * markdown (and re-highlight the code) of every settled message above it.
 * The comparator compares by value, not reference: the store rebuilds every
 * message object on each token, so reference equality would never hold.
 */
const MessageRow = React.memo(
  function MessageRow({ message, isStreaming, onRegenerate }: MessageRowProps) {
    // Reasoning ends once the answer starts arriving.
    const isReasoning = isStreaming && !!message.reasoning && !message.content;

    return (
      <MessageScrollerItem
        messageId={message.id}
        scrollAnchor={message.role === "user"}
        className="group/message-row"
      >
        <Message
          align={message.role === "user" ? "end" : "start"}
          className="text-sm/relaxed"
        >
          <MessageContent>
            {message.role === "user" ? (
              <Stack gap="xs" className="items-end">
                {/* The file's text went to the model, not the screen: rendering it
                  would bury the question under its own context. */}
                {message.file && (
                  <div className="flex max-w-full items-center gap-2 rounded-lg border bg-muted/50 px-2 py-1 text-xs">
                    <DocumentText2 className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{message.file.name}</span>
                    <span className="shrink-0 text-muted-foreground">
                      {formatTextSize(message.file.text)}
                    </span>
                  </div>
                )}
                {/* Users type literally — never parse their asterisks as markdown. */}
                <Bubble variant="muted">
                  <BubbleContent className="whitespace-pre-wrap text-sm/relaxed">
                    {message.content}
                  </BubbleContent>
                </Bubble>
              </Stack>
            ) : (
              <Stack gap="xs">
                {message.reasoning && (
                  <Reasoning isStreaming={isReasoning}>
                    <ReasoningTrigger />
                    <ReasoningContent>{message.reasoning}</ReasoningContent>
                  </Reasoning>
                )}
                {message.content ? (
                  <Markdown>{message.content}</Markdown>
                ) : (
                  !message.reasoning && <PendingStatus />
                )}
                {/* Actions only once the reply has settled — copying or
                  regenerating a half-written answer isn't useful. */}
                {!isStreaming && message.content && (
                  <MessageActions
                    content={message.content}
                    onRegenerate={onRegenerate}
                  />
                )}
              </Stack>
            )}
          </MessageContent>
        </Message>
      </MessageScrollerItem>
    );
  },
  (prev, next) =>
    prev.isStreaming === next.isStreaming &&
    prev.message.id === next.message.id &&
    prev.message.content === next.message.content &&
    prev.message.reasoning === next.message.reasoning &&
    prev.message.file?.name === next.message.file?.name &&
    prev.onRegenerate === next.onRegenerate,
);

export function MessageList({
  messages,
  streamingId,
  onRegenerate,
}: MessageListProps) {
  const lastId = messages.at(-1)?.id;

  return (
    <MessageScrollerProvider>
      <MessageScroller>
        <MessageScrollerViewport>
          <MessageScrollerContent className="mx-auto w-full max-w-3xl px-4 py-page-y">
            {messages.map((message) => (
              <MessageRow
                key={message.id}
                message={message}
                isStreaming={message.id === streamingId}
                // Only the last reply is regenerable — the SDK truncates the
                // transcript from the regenerated message onward anyway.
                onRegenerate={
                  message.id === lastId && message.role === "assistant"
                    ? onRegenerate
                    : undefined
                }
              />
            ))}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <ConversationRail messages={messages} />
        <MessageScrollerButton />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}
