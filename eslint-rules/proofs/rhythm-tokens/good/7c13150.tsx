function HfTokenSection({ onClose }: { onClose: () => void }) {
  const hasToken = useTokenStore((s) => s.hasToken);
  const save = useTokenStore((s) => s.save);
  const clear = useTokenStore((s) => s.clear);

  const [token, setToken] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  const handleSave = async () => {
    const trimmed = token.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      await save(trimmed);
      setToken("");
      toast.success("Hugging Face token saved");
      // Resend whatever failed for want of a token, so an already-sent message
      // gets its reply instead of sitting there unanswered.
      retryPendingConversations();
      onClose();
    } catch (error) {
      toast.error("Token rejected", {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section>
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-medium">Hugging Face token</h3>
        <StatusDot on={hasToken} />
        <span className="ml-auto text-xs text-muted-foreground">chat & codegen</span>
      </div>
      <p className="mt-stack-2xs text-xs text-muted-foreground">
        Cloud chat and codegen via the HF router, billed to your account. Local
        models need no token.
      </p>

      <form
        className="mt-stack-xs flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSave();
        }}
      >
        <Input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="hf_…"
          autoComplete="off"
        />
        {hasToken && (
          <Button type="button" variant="outline" onClick={() => void clear()}>
            Remove
          </Button>
        )}
        <Button type="submit" disabled={!token.trim() || saving}>
          {saving ? "Verifying…" : "Save"}
        </Button>
      </form>
      <p className="mt-stack-xs text-xs text-muted-foreground">
        Create one at{" "}
        <a
          href="https://huggingface.co/settings/tokens/new?ownUserPermissions=inference.serverless.write&tokenType=fineGrained"
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2 hover:text-foreground"
        >
          huggingface.co/settings/tokens
        </a>{" "}
        with “Make calls to Inference Providers” permission.
      </p>
    </section>
  );
}
