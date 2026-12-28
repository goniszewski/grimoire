import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError, fetchAiModels, testAiConnection, testEmbeddingsConnection, updateSettings } from "@/lib/api";
import type { ApiEmbeddingProvider, ApiSettings } from "@/lib/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, ChevronUp, Key, Loader2, Trash2, XCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { catalogError, catalogModelItems } from "./helpers";
import { FALLBACK_PROVIDER_OPTIONS, FallbackProvider, PROVIDER_LABELS, AiFormState, ApiKeyProvider, ApiKeyProviderFormState, EmbeddingsFormState, Provider, aiFormStateFromSettings, apiKeyProviderMeta, defaultAiFormState, defaultEmbeddingsFormState, embeddingsFormStateFromSettings, isKeyRedacted, secretProviderPatch, settingsKeys, stripModelTilde } from "./form-state";

interface AiSettingsSectionProps {
  data: { data: ApiSettings } | undefined;
  isLoading: boolean;
  isError: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

/** Model picker filled from a provider catalog; typing a model not in the list still works. */
function renderCatalogModelField(opts: {
  value: string;
  onValueChange: (model: string) => void;
  items: ReturnType<typeof catalogModelItems>;
  query: { isLoading: boolean; isError: boolean; error: unknown; refetch: () => unknown };
  searchPlaceholder: string;
  /** Accessible name; must be unique per picker on the page. */
  ariaLabel: string;
}) {
  return (
    <Combobox
      value={opts.value}
      onValueChange={opts.onValueChange}
      items={opts.items}
      ariaLabel={opts.ariaLabel}
      placeholder="Select a model…"
      searchPlaceholder={opts.searchPlaceholder}
      emptyText="No matching models"
      allowCustom
      loading={opts.query.isLoading}
      error={catalogError(opts.query)}
      onRetry={() => void opts.query.refetch()}
    />
  );
}

function SavedModelPicker({ provider, value, onValueChange }: Readonly<{
  provider: "requesty" | "xindu";
  value: string;
  onValueChange: (model: string) => void;
}>) {
  const query = useQuery({
    queryKey: settingsKeys.savedModels(provider),
    // Cancel the pending request too: a new key must not reuse its first result.
    queryFn: ({ signal }) => fetchAiModels(provider, false, signal),
    gcTime: 0,
    staleTime: 5 * 60_000,
  });
  const items = useMemo(() => catalogModelItems(query.data), [query.data]);
  const label = PROVIDER_LABELS[provider];
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">Model</Label>
      {renderCatalogModelField({
        value,
        onValueChange,
        items,
        query,
        searchPlaceholder: `Search ${label} models…`,
        ariaLabel: `${label} model`,
      })}
    </div>
  );
}

export function AiSettingsSection({ data, isLoading, isError, onDirtyChange }: AiSettingsSectionProps) {
  const qc = useQueryClient();
  const [ai, setAi] = useState<AiFormState>(() => defaultAiFormState());

  const [embeddings, setEmbeddings] = useState<EmbeddingsFormState>(() => defaultEmbeddingsFormState());

  const [dirty, setDirty] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; error?: string } | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  // Sync server data into local form state on load and after a save. Read
  // through a ref so an unrelated refetch never overwrites unsaved edits,
  // without re-syncing stale data the moment a save clears the dirty flag.
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);
  useEffect(() => {
    if (!data?.data || dirtyRef.current) return;
    const aiSettings = data.data.ai as Partial<ApiSettings["ai"]> | undefined;
    setAi(aiFormStateFromSettings(aiSettings));
    setEmbeddings(embeddingsFormStateFromSettings(aiSettings?.embeddings));
  }, [data]);

  const embeddingsRuntime = data?.data?.runtime?.embeddings ?? null;
  const embeddingsActive = embeddingsRuntime?.enabled === true;

  // ─── OpenRouter model catalog ──────────────────────────────────────────────
  const [freeModelsOnly, setFreeModelsOnly] = useState(true);
  const openRouterModelsQuery = useQuery({
    queryKey: settingsKeys.aiModels(freeModelsOnly),
    queryFn: () => fetchAiModels("openrouter", freeModelsOnly),
    enabled: ai.provider === "openrouter" || ai.fallbacks.includes("openrouter"),
    staleTime: 5 * 60_000,
  });
  const openRouterModelItems = useMemo(
    () => catalogModelItems(openRouterModelsQuery.data),
    [openRouterModelsQuery.data]
  );

  // ─── LiteLLM proxy model catalog ───────────────────────────────────────────
  // Lists the chat models the saved proxy serves (fetched with its saved key).
  const liteLLMModelsQuery = useQuery({
    queryKey: settingsKeys.liteLLMModels,
    queryFn: () => fetchAiModels("litellm", false),
    enabled: ai.provider === "litellm" || ai.fallbacks.includes("litellm"),
    staleTime: 5 * 60_000,
  });
  const liteLLMModelItems = useMemo(
    () => catalogModelItems(liteLLMModelsQuery.data),
    [liteLLMModelsQuery.data]
  );

  const buildAiSettingsPatch = () => {
    // Build the patch. For API keys that are still showing the redacted
    // sentinel (user didn't touch them), omit the field entirely so the
    // daemon's deepMerge leaves the real stored key unchanged.
    const openaiPatch: { api_key?: string; model: string } = { model: ai.openai.model };
    if (!isKeyRedacted(ai.openai.api_key)) {
      openaiPatch.api_key = ai.openai.api_key;
    }

    return {
      ai: {
        provider: ai.provider,
        fallbacks: ai.fallbacks,
        openai: openaiPatch,
        ollama: { base_url: ai.ollama.base_url, model: ai.ollama.model },
        anthropic: secretProviderPatch(ai.anthropic),
        openrouter: secretProviderPatch(ai.openrouter),
        openai_compatible: secretProviderPatch(ai.openai_compatible),
        deepseek: secretProviderPatch(ai.deepseek),
        cheaperinference: secretProviderPatch(ai.cheaperinference),
        requesty: secretProviderPatch(ai.requesty),
        xindu: secretProviderPatch(ai.xindu),
        litellm: secretProviderPatch(ai.litellm),
        embeddings: {
          provider: embeddings.provider,
          model: embeddings.model,
          openai: isKeyRedacted(embeddings.openai.api_key) ? {} : { api_key: embeddings.openai.api_key },
          ollama: { base_url: embeddings.ollama.base_url },
          openai_compatible: secretProviderPatch(embeddings.openai_compatible),
        },
      },
    };
  };

  const saveMutation = useMutation({
    mutationFn: () => updateSettings(buildAiSettingsPatch()),
    onSuccess: ({ data: saved }) => {
      // A key-only change can leave the refetched (redacted) settings identical.
      setAi(aiFormStateFromSettings(saved.ai));
      setEmbeddings(embeddingsFormStateFromSettings(saved.ai.embeddings));
      setDirty(false);
      setTestResult(null);
      qc.invalidateQueries({ queryKey: settingsKeys.all });
      toast.success("Settings saved");
    },
    onError: (err: Error) => {
      toast.error("Failed to save settings", { description: err.message });
    },
  });

  // Test connection uses persisted daemon settings, so save any edited form
  // values first to ensure the selected provider and model are the ones tested.
  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      if (dirty) {
        await saveMutation.mutateAsync();
      }
      const json = await testAiConnection();
      setTestResult(json);
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail ?? err.message : String(err);
      setTestResult({ ok: false, error: msg });
    } finally {
      setTesting(false);
    }
  };

  // ─── Fallback providers ───────────────────────────────────────────────────
  const [openFallback, setOpenFallback] = useState<FallbackProvider | null>(null);
  const [fallbackTests, setFallbackTests] = useState<
    Partial<Record<FallbackProvider, { ok: boolean; error?: string } | "running">>
  >({});
  const savedFallbackStatus = new Map(
    (data?.data?.runtime?.llm_fallbacks ?? []).map((f) => [f.provider as string, f.enabled])
  );
  const availableFallbacks = FALLBACK_PROVIDER_OPTIONS.filter(
    (candidate) => candidate !== ai.provider && !ai.fallbacks.includes(candidate)
  );

  function setFallbacks(next: FallbackProvider[]) {
    setAi((prev) => ({ ...prev, fallbacks: next }));
    setDirty(true);
  }

  function addFallback(provider: FallbackProvider) {
    setFallbacks([...ai.fallbacks, provider]);
    setOpenFallback(provider);
  }

  function moveFallback(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= ai.fallbacks.length) return;
    const next = [...ai.fallbacks];
    [next[index], next[target]] = [next[target], next[index]];
    setFallbacks(next);
  }

  function removeFallback(provider: FallbackProvider) {
    setFallbacks(ai.fallbacks.filter((p) => p !== provider));
    if (openFallback === provider) setOpenFallback(null);
  }

  async function testFallback(provider: FallbackProvider) {
    setFallbackTests((prev) => ({ ...prev, [provider]: "running" }));
    try {
      if (dirty) await saveMutation.mutateAsync();
      const json = await testAiConnection(provider);
      setFallbackTests((prev) => ({ ...prev, [provider]: json }));
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail ?? err.message : String(err);
      setFallbackTests((prev) => ({ ...prev, [provider]: { ok: false, error: msg } }));
    }
  }

  // ─── Embedding connection test ────────────────────────────────────────────
  const [embeddingTest, setEmbeddingTest] = useState<
    { ok: boolean; error?: string; message?: string } | "running" | null
  >(null);

  async function handleTestEmbeddings() {
    setEmbeddingTest("running");
    try {
      if (dirty) await saveMutation.mutateAsync();
      setEmbeddingTest(await testEmbeddingsConnection());
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail ?? err.message : String(err);
      setEmbeddingTest({ ok: false, error: msg });
    }
  }

  const EMBEDDING_PRESETS: Array<{
    label: string;
    description: string;
    apply: () => void;
    active: boolean;
  }> = [
    {
      label: "Local (Ollama)",
      description: "Private, no key. Needs `ollama pull nomic-embed-text`.",
      active: embeddings.provider === "ollama",
      apply: () => {
        setEmbeddings((prev) => ({ ...prev, provider: "ollama", model: "nomic-embed-text" }));
        setEmbeddingTest(null);
        setDirty(true);
      },
    },
    {
      label: "OpenAI",
      description: "Hosted, uses an API key.",
      active: embeddings.provider === "openai",
      apply: () => {
        setEmbeddings((prev) => ({ ...prev, provider: "openai", model: "text-embedding-3-small" }));
        setEmbeddingTest(null);
        setDirty(true);
      },
    },
    {
      label: "Self-hosted endpoint",
      description: "LiteLLM, vLLM, LM Studio or any OpenAI-compatible server.",
      active: embeddings.provider === "openai_compatible",
      apply: () => {
        setEmbeddings((prev) => ({ ...prev, provider: "openai_compatible" }));
        setEmbeddingTest(null);
        setDirty(true);
      },
    },
  ];

  // The daemon, not the browser, calls the provider. When the UI is opened from
  // another host (Docker, remote server), "localhost" means the daemon's host.
  const uiIsRemote =
    typeof window !== "undefined" &&
    !["localhost", "127.0.0.1", "[::1]", "::1"].includes(window.location.hostname);
  function isLoopbackUrl(value: string): boolean {
    try {
      const host = new URL(value).hostname;
      return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
    } catch {
      return false;
    }
  }
  const loopbackHint = (value: string) =>
    uiIsRemote && isLoopbackUrl(value) ? (
      <p className="text-xs text-warning">
        <code>localhost</code> here means the machine or container running the Grimoire daemon, not the
        device you&apos;re browsing from. If Ollama runs elsewhere (for example in Docker), use its service
        name or <code>host.docker.internal</code>.
      </p>
    ) : null;

  function discardChanges() {
    if (!data?.data) return;
    const aiSettings = data.data.ai as Partial<ApiSettings["ai"]> | undefined;
    setAi(aiFormStateFromSettings(aiSettings));
    setEmbeddings(embeddingsFormStateFromSettings(aiSettings?.embeddings));
    setTestResult(null);
    setEmbeddingTest(null);
    setFallbackTests({});
    setDirty(false);
  }

  function updateAiProvider(provider: Provider) {
    // A provider can't be its own fallback; drop it from the list if it was one.
    setAi((prev) => ({
      ...prev,
      provider,
      fallbacks: prev.fallbacks.filter((fallback) => fallback !== provider),
    }));
    setTestResult(null); // stale result no longer applies to new provider
    setDirty(true);
  }

  function updateAiOpenai(patch: Partial<AiFormState["openai"]>) {
    setAi((prev) => ({ ...prev, openai: { ...prev.openai, ...patch } }));
    setTestResult(null);
    setFallbackTests({});
    setDirty(true);
  }

  function updateAiOllama(patch: Partial<AiFormState["ollama"]>) {
    setAi((prev) => ({ ...prev, ollama: { ...prev.ollama, ...patch } }));
    setTestResult(null);
    setFallbackTests({});
    setDirty(true);
  }

  function updateAiApiKeyProvider(provider: ApiKeyProvider, patch: Partial<ApiKeyProviderFormState>) {
    setAi((prev) => ({
      ...prev,
      [provider]: { ...prev[provider], ...patch },
    }));
    setTestResult(null);
    setFallbackTests({});
    setDirty(true);
  }

  function updateEmbeddingsProvider(provider: ApiEmbeddingProvider) {
    setEmbeddings((prev) => {
      // openai and ollama share one model field. If it still holds the other
      // provider's default, switch to this provider's default so the new
      // provider isn't asked for a model it doesn't have.
      const defaults: Partial<Record<ApiEmbeddingProvider, string>> = {
        openai: "text-embedding-3-small",
        ollama: "nomic-embed-text",
      };
      const keepsOldDefault = !prev.model.trim() || prev.model === defaults[prev.provider];
      const nextDefault = defaults[provider];
      return {
        ...prev,
        provider,
        model: nextDefault && keepsOldDefault ? nextDefault : prev.model,
      };
    });
    setEmbeddingTest(null);
    setDirty(true);
  }

  function updateEmbeddingsModel(model: string) {
    setEmbeddings((prev) => ({ ...prev, model }));
    setDirty(true);
  }

  function updateEmbeddingOpenAi(patch: Partial<EmbeddingsFormState["openai"]>) {
    setEmbeddings((prev) => ({ ...prev, openai: { ...prev.openai, ...patch } }));
    setDirty(true);
  }

  function updateEmbeddingOllama(patch: Partial<EmbeddingsFormState["ollama"]>) {
    setEmbeddings((prev) => ({ ...prev, ollama: { ...prev.ollama, ...patch } }));
    setDirty(true);
  }

  function updateEmbeddingOpenAiCompatible(patch: Partial<ApiKeyProviderFormState>) {
    setEmbeddings((prev) => ({
      ...prev,
      openai_compatible: { ...prev.openai_compatible, ...patch },
    }));
    setDirty(true);
  }

  const canSave = dirty && !isLoading && !isError && !saveMutation.isPending;
  const canTest = ai.provider !== "none" && !testing && !saveMutation.isPending;

  function renderApiKeyFields(provider: ApiKeyProvider) {
    const config = ai[provider];
    const meta = apiKeyProviderMeta[provider];
    return (
      <>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-xs" htmlFor={`${provider}-api-key`}>API Key</Label>
            {provider === "xindu" && (
              <a
                href="https://xindu.xyz"
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-accent-foreground underline underline-offset-2"
              >
                Get API key
              </a>
            )}
          </div>
          <Input
            id={`${provider}-api-key`}
            type="password"
            value={config.api_key}
            onChange={(e) => updateAiApiKeyProvider(provider, { api_key: e.target.value })}
            placeholder={meta.apiKeyPlaceholder}
            className="h-8 text-sm font-mono"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Base URL</Label>
          <Input
            value={config.base_url}
            onChange={(e) => updateAiApiKeyProvider(provider, { base_url: e.target.value })}
            placeholder={meta.baseUrlPlaceholder}
            className="h-8 text-sm font-mono"
          />
        </div>
      </>
    );
  }

  function renderModelField(provider: ApiKeyProvider) {
    const config = ai[provider];
    const meta = apiKeyProviderMeta[provider];
    return (
      <div className="space-y-1.5">
        <Label className="text-xs">Model</Label>
        <Input
          value={config.model}
          onChange={(e) => updateAiApiKeyProvider(provider, { model: e.target.value })}
          placeholder={meta.modelPlaceholder}
          className="h-8 text-sm font-mono"
        />
      </div>
    );
  }

  function renderApiKeyProviderFields(provider: ApiKeyProvider) {
    return (
      <>
        {renderApiKeyFields(provider)}
        {renderModelField(provider)}
      </>
    );
  }

  function hasSavedCatalog(provider: "requesty" | "xindu") {
    const saved = data?.data.ai?.[provider];
    const form = ai[provider];
    return isKeyRedacted(form.api_key) && saved?.api_key === form.api_key && saved.base_url === form.base_url;
  }

  function renderProviderFields(p: Provider) {
    return (
      <>
                {p === "openai" && (
                  <>
                    <div className="space-y-1.5">
                      <Label className="text-xs">API Key</Label>
                      <Input
                        type="password"
                        value={ai.openai.api_key}
                        onChange={(e) => updateAiOpenai({ api_key: e.target.value })}
                        placeholder="sk-…"
                        className="h-8 text-sm font-mono"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs">Model</Label>
                      <Input
                        value={ai.openai.model}
                        onChange={(e) => updateAiOpenai({ model: e.target.value })}
                        placeholder="gpt-4o-mini"
                        className="h-8 text-sm font-mono"
                      />
                    </div>
                  </>
                )}

                {p === "ollama" && (
                  <>
                    <div className="space-y-1.5">
                      <Label className="text-xs">Base URL</Label>
                      <Input
                        value={ai.ollama.base_url}
                        onChange={(e) => updateAiOllama({ base_url: e.target.value })}
                        placeholder="http://localhost:11434"
                        className="h-8 text-sm font-mono"
                      />
                      {loopbackHint(ai.ollama.base_url)}
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs">Model</Label>
                      <Input
                        value={ai.ollama.model}
                        onChange={(e) => updateAiOllama({ model: e.target.value })}
                        placeholder="llama3"
                        className="h-8 text-sm font-mono"
                      />
                    </div>
                  </>
                )}

                {p === "anthropic" && renderApiKeyProviderFields("anthropic")}
                {p === "openrouter" && (
                  <>
                    {renderApiKeyFields("openrouter")}
                    <div className="space-y-1.5">
                      <Label className="text-xs">Model</Label>
                      {renderCatalogModelField({
                        value: ai.openrouter.model,
                        onValueChange: (model) =>
                          updateAiApiKeyProvider("openrouter", { model: stripModelTilde(model) }),
                        items: openRouterModelItems,
                        query: openRouterModelsQuery,
                        searchPlaceholder: "Search OpenRouter models…",
                        ariaLabel: "OpenRouter model",
                      })}
                      <div className="flex items-center gap-2 pt-1">
                        <Checkbox
                          id="free-models-only"
                          checked={freeModelsOnly}
                          onCheckedChange={(checked) => setFreeModelsOnly(checked === true)}
                        />
                        <Label
                          htmlFor="free-models-only"
                          className="cursor-pointer text-xs font-normal text-muted-foreground"
                        >
                          Free models only
                        </Label>
                      </div>
                    </div>
                  </>
                )}
                {p === "openai_compatible" && renderApiKeyProviderFields("openai_compatible")}
                {p === "deepseek" && renderApiKeyProviderFields("deepseek")}
                {p === "cheaperinference" && renderApiKeyProviderFields("cheaperinference")}
                {(p === "requesty" || p === "xindu") && (
                  <>
                    {renderApiKeyFields(p)}
                    {hasSavedCatalog(p) ? (
                      <SavedModelPicker
                        provider={p}
                        value={ai[p].model}
                        onValueChange={(model) => updateAiApiKeyProvider(p, { model })}
                      />
                    ) : (
                      <>
                        {renderModelField(p)}
                        <p className="text-xs text-muted-foreground">
                          Save your API key and base URL to browse models, or enter a model ID manually.
                        </p>
                      </>
                    )}
                  </>
                )}
                {p === "litellm" && (
                  <>
                    {renderApiKeyFields("litellm")}
                    <div className="space-y-1.5">
                      <Label className="text-xs">Model</Label>
                      {renderCatalogModelField({
                        value: ai.litellm.model,
                        onValueChange: (model) => updateAiApiKeyProvider("litellm", { model }),
                        items: liteLLMModelItems,
                        query: liteLLMModelsQuery,
                        searchPlaceholder: "Search proxy models…",
                        ariaLabel: "LiteLLM proxy model",
                      })}
                      <p className="text-xs text-muted-foreground">
                        Models served by the saved proxy. Save after changing the proxy URL or key to refresh the list.
                      </p>
                    </div>
                  </>
                )}
      </>
    );
  }

  return (
    <fieldset disabled={saveMutation.isPending} className="min-w-0 space-y-10">
            {/* LLM Provider */}
            <section id="settings-ai" className="scroll-mt-24 space-y-4">
              <div>
                <h2 className="text-sm font-semibold">LLM Provider</h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Used for summarisation, tagging, and organisation suggestions.
                </p>
              </div>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label className="text-xs">Provider</Label>
                  <Select value={ai.provider} onValueChange={(v) => updateAiProvider(v as Provider)}>
                    <SelectTrigger className="h-8 text-sm" aria-label="LLM provider">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="openai">OpenAI</SelectItem>
                      <SelectItem value="ollama">Ollama</SelectItem>
                      <SelectItem value="anthropic">Anthropic</SelectItem>
                      <SelectItem value="openrouter">OpenRouter</SelectItem>
                      <SelectItem value="openai_compatible">OpenAI compatible</SelectItem>
                      <SelectItem value="deepseek">DeepSeek</SelectItem>
                      <SelectItem value="cheaperinference">Cheaper Inference</SelectItem>
                      <SelectItem value="requesty">Requesty</SelectItem>
                      <SelectItem value="xindu">Xindu</SelectItem>
                      <SelectItem value="litellm">LiteLLM</SelectItem>
                      <SelectItem value="none">None</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {ai.provider !== "none" && renderProviderFields(ai.provider)}

                {ai.provider !== "none" && (
                  <div className="flex items-center gap-3">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleTestConnection}
                      disabled={!canTest}
                      title={dirty ? "Save changes and test the current configuration" : undefined}
                    >
                      {testing && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                      Test connection
                    </Button>
                    {testResult !== null && (
                      <span className="flex items-center gap-1.5 text-xs">
                        {testResult.ok ? (
                          <>
                            <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                            <span className="text-success">Connected</span>
                          </>
                        ) : (
                          <>
                            <XCircle className="h-3.5 w-3.5 text-destructive" />
                            <span className="text-destructive truncate max-w-xs">
                              {testResult.error ?? "Failed"}
                            </span>
                          </>
                        )}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </section>

            {ai.provider !== "none" && (
              <>
                <div className="border-t" />

                {/* Fallback LLM providers */}
                <section id="settings-ai-fallbacks" className="scroll-mt-24 space-y-4">
                  <div>
                    <h2 className="text-sm font-semibold">Fallback providers</h2>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Optional. If the LLM provider above fails, Grimoire tries these in order before giving
                      up on summaries and tags. Each fallback keeps its own credentials.
                    </p>
                  </div>

                  {ai.fallbacks.length === 0 ? (
                    <p className="rounded border border-dashed px-3 py-2 text-xs text-muted-foreground">
                      No fallbacks. Enrichment fails if {PROVIDER_LABELS[ai.provider]} is unavailable.
                    </p>
                  ) : (
                    <ol className="space-y-2" aria-label="Fallback providers in order">
                      {ai.fallbacks.map((provider, index) => {
                        const test = fallbackTests[provider];
                        const saved = savedFallbackStatus.get(provider);
                        const isOpen = openFallback === provider;
                        return (
                          <li key={provider} className="rounded border bg-muted/30">
                            <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                              <span className="font-mono text-xs text-muted-foreground">{index + 1}.</span>
                              <span className="text-sm font-medium">{PROVIDER_LABELS[provider]}</span>
                              <span
                                className={`text-xs ${saved ? "text-success" : "text-muted-foreground"}`}
                              >
                                {saved === undefined ? "unsaved" : saved ? "configured" : "needs configuration"}
                              </span>
                              <div className="ml-auto flex items-center gap-1">
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-7 w-7"
                                  aria-label={`Move ${PROVIDER_LABELS[provider]} up`}
                                  disabled={index === 0}
                                  onClick={() => moveFallback(index, -1)}
                                >
                                  <ChevronUp className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-7 w-7"
                                  aria-label={`Move ${PROVIDER_LABELS[provider]} down`}
                                  disabled={index === ai.fallbacks.length - 1}
                                  onClick={() => moveFallback(index, 1)}
                                >
                                  <ChevronDown className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-7"
                                  onClick={() => setOpenFallback(isOpen ? null : provider)}
                                  aria-expanded={isOpen}
                                >
                                  {isOpen ? "Hide" : "Configure"}
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-7"
                                  disabled={test === "running" || saveMutation.isPending}
                                  onClick={() => void testFallback(provider)}
                                  aria-label={`Test ${PROVIDER_LABELS[provider]} fallback`}
                                >
                                  {test === "running" && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
                                  Test
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-7 w-7"
                                  aria-label={`Remove ${PROVIDER_LABELS[provider]} fallback`}
                                  onClick={() => removeFallback(provider)}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </div>
                            </div>
                            {test && test !== "running" && (
                              <p
                                className={`px-3 pb-2 text-xs ${test.ok ? "text-success" : "text-destructive"}`}
                              >
                                {test.ok ? "Connected" : test.error ?? "Failed"}
                              </p>
                            )}
                            {isOpen && (
                              <div className="space-y-3 border-t px-3 py-3">{renderProviderFields(provider)}</div>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  )}

                  {availableFallbacks.length > 0 && (
                    <div className="flex items-center gap-2">
                      <Select
                        value=""
                        onValueChange={(v) => addFallback(v as FallbackProvider)}
                      >
                        <SelectTrigger className="h-8 w-56 text-sm" aria-label="Add fallback provider">
                          <SelectValue placeholder="Add fallback provider…" />
                        </SelectTrigger>
                        <SelectContent>
                          {availableFallbacks.map((candidate) => (
                            <SelectItem key={candidate} value={candidate}>
                              {PROVIDER_LABELS[candidate]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </section>
              </>
            )}

            <div className="border-t" />

            {/* Embedding Provider */}
            <section className="space-y-4">
              <div>
                <h2 className="text-sm font-semibold">Embedding Provider</h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Used for semantic search and similarity features. Configured separately from the LLM
                  provider, so you can mix a remote LLM with local embeddings.
                </p>
                {embeddingsRuntime && (
                  <p
                    className={`mt-1.5 flex items-center gap-1.5 text-xs ${
                      embeddingsActive ? "text-success" : "text-muted-foreground"
                    }`}
                    data-testid="embeddings-status"
                  >
                    {embeddingsActive ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5" />
                    )}
                    {embeddingsActive
                      ? `Active: ${embeddingsRuntime.provider} · ${embeddingsRuntime.model ?? "no model"}`
                      : "Not configured — semantic search and related bookmarks are off."}
                  </p>
                )}
              </div>

              <div className="space-y-3">
                <div role="group" aria-label="Embedding presets" className="grid gap-2 sm:grid-cols-3">
                  {EMBEDDING_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={preset.apply}
                      aria-pressed={preset.active}
                      className={`rounded border px-3 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        preset.active ? "border-foreground/40 bg-muted" : ""
                      }`}
                    >
                      <span className="block text-xs font-medium">{preset.label}</span>
                      <span className="block text-xs text-muted-foreground">{preset.description}</span>
                    </button>
                  ))}
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">Provider</Label>
                  <Select
                    value={embeddings.provider}
                    onValueChange={(v) => updateEmbeddingsProvider(v as ApiEmbeddingProvider)}
                  >
                    <SelectTrigger className="h-8 text-sm" aria-label="Embedding provider">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="openai">OpenAI</SelectItem>
                      <SelectItem value="ollama">Ollama</SelectItem>
                      <SelectItem value="openai_compatible">OpenAI compatible</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {embeddings.provider === "openai_compatible" ? (
                  <>
                    <div className="space-y-1.5">
                      <Label className="text-xs">API Key</Label>
                      <Input
                        type="password"
                        value={embeddings.openai_compatible.api_key}
                        onChange={(e) => updateEmbeddingOpenAiCompatible({ api_key: e.target.value })}
                        placeholder="optional"
                        className="h-8 text-sm font-mono"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs">Base URL</Label>
                      <Input
                        value={embeddings.openai_compatible.base_url}
                        onChange={(e) => updateEmbeddingOpenAiCompatible({ base_url: e.target.value })}
                        placeholder="http://localhost:8000/v1"
                        className="h-8 text-sm font-mono"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs">Model</Label>
                      <Input
                        value={embeddings.openai_compatible.model}
                        onChange={(e) => updateEmbeddingOpenAiCompatible({ model: e.target.value })}
                        placeholder="custom-embedding-model"
                        className="h-8 text-sm font-mono"
                      />
                    </div>
                  </>
                ) : (
                  <>
                    {embeddings.provider === "openai" && (
                      <div className="space-y-1.5">
                        <Label className="text-xs">API Key</Label>
                        <Input
                          type="password"
                          value={embeddings.openai.api_key}
                          onChange={(e) => updateEmbeddingOpenAi({ api_key: e.target.value })}
                          placeholder="optional — defaults to the OpenAI LLM key"
                          className="h-8 text-sm font-mono"
                        />
                      </div>
                    )}
                    {embeddings.provider === "ollama" && (
                      <div className="space-y-1.5">
                        <Label className="text-xs">Base URL</Label>
                        <Input
                          value={embeddings.ollama.base_url}
                          onChange={(e) => updateEmbeddingOllama({ base_url: e.target.value })}
                          placeholder={ai.ollama.base_url || "http://localhost:11434"}
                          className="h-8 text-sm font-mono"
                        />
                        <p className="text-xs text-muted-foreground">
                          Independent of your LLM provider. Leave empty to reuse the Ollama LLM URL.
                        </p>
                        {loopbackHint(embeddings.ollama.base_url || ai.ollama.base_url)}
                      </div>
                    )}
                    <div className="space-y-1.5">
                      <Label className="text-xs">Model</Label>
                      <Input
                        value={embeddings.model}
                        onChange={(e) => updateEmbeddingsModel(e.target.value)}
                        placeholder={
                          embeddings.provider === "openai"
                            ? "text-embedding-3-small"
                            : "nomic-embed-text"
                        }
                        className="h-8 text-sm font-mono"
                      />
                      {embeddings.provider === "ollama" && (
                        <p className="text-xs text-muted-foreground">
                          Make sure the model is installed: <code>ollama pull {embeddings.model || "nomic-embed-text"}</code>
                        </p>
                      )}
                    </div>
                  </>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleTestEmbeddings()}
                    disabled={embeddingTest === "running" || saveMutation.isPending}
                    title={dirty ? "Saves your changes, then tests the saved embedding provider" : undefined}
                  >
                    {embeddingTest === "running" && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                    Test embeddings
                  </Button>
                  {embeddingTest && embeddingTest !== "running" && (
                    <span className="flex items-center gap-1.5 text-xs" role="status">
                      {embeddingTest.ok ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                          <span className="text-success">{embeddingTest.message ?? "Connected"}</span>
                        </>
                      ) : (
                        <>
                          <XCircle className="h-3.5 w-3.5 text-destructive" />
                          <span className="text-destructive truncate max-w-md">
                            {embeddingTest.error ?? "Failed"}
                          </span>
                        </>
                      )}
                    </span>
                  )}
                </div>
              </div>
            </section>

            {(dirty || saveMutation.isPending) && (
              <div
                role="region"
                aria-label="Unsaved AI settings"
                className="sticky bottom-4 z-10 flex items-center gap-3 rounded-lg border bg-card/95 px-4 py-2.5 shadow-md backdrop-blur"
              >
                <p className="flex-1 text-xs text-warning font-mono">Unsaved AI changes</p>
                <Button variant="ghost" size="sm" onClick={discardChanges} disabled={saveMutation.isPending}>
                  Discard
                </Button>
                <Button size="sm" onClick={() => saveMutation.mutate()} disabled={!canSave}>
                  {saveMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                  Save
                </Button>
              </div>
            )}
    </fieldset>
  );
}
