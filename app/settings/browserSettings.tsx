"use client";

import { useCallback, useContext, useEffect, useRef, useState } from "react";
import useRouter from "@/lib/useAppRouter";
import { useSettingsParams } from "@/lib/useUrlParams";
import { RotateCcw, MonitorPlay, ChevronRight, PlusCircle, Trash2, Info, Eye, EyeOff, Pencil, KeyRound, CheckCircle2, Loader2, Cloud, Laptop, Server, Minus, Plus } from "lucide-react";
import { getQuerySettingsNavigationToast } from "@/components/ui/toaster";
import { areCaptionKeysEqual, cn, getActiveConnectionIdGlobal, getConnectionEpoch, getDefaultQuery } from "@/lib/utils";
import { useToast } from "@/components/ui/use-toast";
import { Switch } from "@/components/ui/switch";
import { Slider } from "@/components/ui/slider";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { detectProviderFromApiKey, getProviderDisplayName } from "@/lib/ai-provider-utils";
import { looksServerEncrypted, serverEncrypt } from "@/lib/server-encryption";
import { selectStoredModel } from "@/lib/storedModelSelection";
import { CHAT_API_KEYS_STORAGE_KEY, type ChatKeyState, getSelectedChatApiKey, persistSelectedChatApiKeyId, pickCommittedChatApiKey } from "@/lib/chat-api-key-storage";
import { getConnectionPrefix, removeConnectionItem, setConnectionItem } from "@/lib/connection-storage";
import { MAX_GRAPH_TABS, MIN_GRAPH_TABS } from "@/lib/useGraphTabs";
import { GRAPH_SORT_ORDERS, GRAPH_SORT_ORDER_LABELS, type GraphSortOrder } from "@/lib/graphSortOrder";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BrowserSettingsContext, ConnectionContext, type ChatModelSource, type LocalLlmProvider } from "../components/provider";
import Button from "../components/ui/Button";
import HelpTip from "../components/ui/HelpTip";
import Input from "../components/ui/Input";
import ModelSelector from "./ModelSelector";

const LOCAL_LLM_ENDPOINTS: Record<LocalLlmProvider, string> = {
    ollama: "http://localhost:11434",
    lmstudio: "http://localhost:1234/v1",
};

const LOCAL_LLM_LABELS: Record<LocalLlmProvider, string> = {
    ollama: "Ollama",
    lmstudio: "LM Studio",
};

export default function BrowserSettings() {
    const {
        newSettings: {
            querySettings: {
                limitSettings: {
                    newLimit,
                    setNewLimit,
                },
                expansionLimitSettings: {
                    newExpansionLimit,
                    setNewExpansionLimit,
                },
                newRunDefaultQuery,
                setNewRunDefaultQuery,
                newDefaultQuery,
                setNewDefaultQuery,
                newTimeout,
                setNewTimeout,
            },
            userExperienceSettings: {
                captionKeysSettings: { newCaptionsKeys, setNewCaptionsKeys, newShowPropertyKeyPrefix, setNewShowPropertyKeyPrefix },
                tableViewSettings: { newColumnWidth, setNewColumnWidth, newRowHeight, setNewRowHeight, newRowHeightExpandMultiple, setNewRowHeightExpandMultiple },
                newRefreshInterval,
                setNewRefreshInterval,
                newMaxTabs,
                setNewMaxTabs,
                newGraphsSortOrder,
                setNewGraphsSortOrder,
            },
            chatSettings: { setNewSecretKey, newMaxSavedMessages, setNewMaxSavedMessages, newCypherOnly, setNewCypherOnly, newChatModelSource, setNewChatModelSource, newLocalLlmProvider, setNewLocalLlmProvider, newLocalLlmEndpoint, setNewLocalLlmEndpoint, newModel, setNewModel },
            graphInfo: { newMaxItemsForSearch, setNewMaxItemsForSearch },
        },
        settings: {
            querySettings: {
                runDefaultQuery,
                defaultQuery,
                setDefaultQuery,
                timeout: timeoutValue,
                limitSettings: { limit },
                expansionLimitSettings: { expansionLimit },
            },
            userExperienceSettings: {
                captionKeysSettings: { captionsKeys, showPropertyKeyPrefix },
                refreshInterval,
                maxTabs,
                graphsSortOrder,
                tableViewSettings: { columnWidth, rowHeight, rowHeightExpandMultiple },
            },
            chatSettings: { secretKey, chatApiKeys, selectedChatApiKeyId, chatModelSource, localLlmProvider, localLlmEndpoint, model, setModel, setSecretKey, setSelectedChatApiKeyId, setChatApiKeys, maxSavedMessages, cypherOnly, perSourceModels, setPerSourceModels },
            graphInfo: { maxItemsForSearch },
        },
        hasChanges,
        setHasChanges,
        resetSettings,
        saveSettings,
        replayTutorial,
        settingsLoaded,
    } = useContext(BrowserSettingsContext);

    const { activeConnectionId, prefixConnectionId, switchPending } = useContext(ConnectionContext);

    const scrollableContainerRef = useRef<HTMLDivElement>(null);

    const { toast } = useToast();
    const router = useRouter();

    const [isResetting, setIsResetting] = useState(false);
    const [draftsReady, setDraftsReady] = useState(false);
    const [modelDisplayNames, setModelDisplayNames] = useState<string[]>([]);
    const [isLoadingModels, setIsLoadingModels] = useState(false);
    const [isManualLocalModelLoad, setIsManualLocalModelLoad] = useState(false);
    const [modelsMessage, setModelsMessage] = useState("Enter an API key to load live models.");
    const [keyInput, setKeyInput] = useState("");
    const [isAddingKey, setIsAddingKey] = useState(false);
    const [showNewKeyInput, setShowNewKeyInput] = useState(false);
    const [editingKeyId, setEditingKeyId] = useState<string | null>(null);
    const [editingKeyValue, setEditingKeyValue] = useState("");
    const [visibleKeyIds, setVisibleKeyIds] = useState<Set<string>>(new Set());
    const [isEditInputRevealed, setIsEditInputRevealed] = useState(true);
    // Mirrors editingKeyId for saves that finish after an await.
    const editingKeyIdRef = useRef<string | null>(null);
    // Bumped whenever a key edit starts or ends, so a save that finishes after
    // its edit was cancelled or replaced can be recognised before it commits.
    const editGenerationRef = useRef(0);
    // Bumped on unmount: this instance's keyStateRef stops tracking the
    // provider then, so a pending key save must not commit from it.
    const unmountGenerationRef = useRef(0);
    const keySelectionGenerationRef = useRef(0);
    const editingSelectionGenerationRef = useRef(0);
    const keyStateRef = useRef<ChatKeyState>({ keys: chatApiKeys, selectedId: selectedChatApiKeyId });
    useEffect(() => {
        if (keyStateRef.current.keys !== chatApiKeys || keyStateRef.current.selectedId !== selectedChatApiKeyId) {
            keyStateRef.current = { keys: chatApiKeys, selectedId: selectedChatApiKeyId };
        }
    }, [chatApiKeys, selectedChatApiKeyId]);
    useEffect(() => () => {
        editGenerationRef.current += 1;
        unmountGenerationRef.current += 1;
        editingKeyIdRef.current = null;
    }, []);

    const handleCancelEditKey = useCallback(() => {
        editGenerationRef.current += 1;
        editingKeyIdRef.current = null;
        setEditingKeyId(null);
        setEditingKeyValue("");
    }, []);

    const handleDiscardSettings = useCallback(() => {
        handleCancelEditKey();
        resetSettings();
    }, [handleCancelEditKey, resetSettings]);

    const [activeSelectedChatApiKeyId, setActiveSelectedChatApiKeyId] = useState("");
    const [modelLoadNonce, setModelLoadNonce] = useState(0);
    const [loadingChatApiKeyId, setLoadingChatApiKeyId] = useState("");
    const [deleteKeyDialogOpen, setDeleteKeyDialogOpen] = useState(false);
    const [pendingDeleteKeyId, setPendingDeleteKeyId] = useState<string | null>(null);
    const [isDeletingKey, setIsDeletingKey] = useState(false);
    const modelFetchRequestIdRef = useRef(0);
    const modelFetchAbortRef = useRef<AbortController | null>(null);
    const modelResultsConnectionRef = useRef<{ id: string | null; epoch: number } | null>(null);
    const latestModelRef = useRef(newModel);
    latestModelRef.current = newModel;

    useEffect(() => {
        modelFetchRequestIdRef.current += 1;
        modelFetchAbortRef.current?.abort();
        modelFetchAbortRef.current = null;
        modelResultsConnectionRef.current = null;
        setModelDisplayNames([]);
        setIsLoadingModels(false);
        setIsManualLocalModelLoad(false);
        setLoadingChatApiKeyId("");
        setKeyInput("");
        handleCancelEditKey();
        setVisibleKeyIds(new Set());
    }, [activeConnectionId, prefixConnectionId, handleCancelEditKey]);
    const [expandedSections, setExpandedSections] = useState({
        queryExecution: false,
        chat: false,
        graphInfo: false,
        userExperience: false
    });
    const [newCaption, setNewCaption] = useState("");

    // Deep-link support: arriving at /settings?tab=Browser&focus=timeout opens the
    // (collapsed-by-default) Query Execution section and focuses the timeout field.
    // Two effects keep this deterministic: first expand, then focus once the input mounts.
    const { focus: focusParam, setFocus } = useSettingsParams();
    const focusHandledRef = useRef(false);

    useEffect(() => {
        if (focusParam === "timeout" && !focusHandledRef.current) {
            setExpandedSections(prev => ({ ...prev, queryExecution: true }));
        }
    }, [focusParam]);

    useEffect(() => {
        if (focusParam === "timeout" && expandedSections.queryExecution && !focusHandledRef.current) {
            focusHandledRef.current = true;
            const input = document.getElementById("timeoutInput") as HTMLInputElement | null;
            input?.scrollIntoView({ block: "center" });
            input?.focus();
            setFocus(""); // consume the param (preserves tab) so it doesn't re-fire
        }
    }, [focusParam, expandedSections.queryExecution, setFocus]);

    // Re-arm the guard once the param is consumed/cleared, so a later ?focus=timeout
    // deep-link works even if the Settings page is still mounted (no remount).
    useEffect(() => {
        if (focusParam !== "timeout") focusHandledRef.current = false;
    }, [focusParam]);

    const toggleSection = (section: keyof typeof expandedSections) => {
        setExpandedSections(prev => ({ ...prev, [section]: !prev[section] }));
    };

    const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
    const nudgeSlider = (
        current: number,
        delta: number,
        min: number,
        max: number,
        setter: (value: number) => void,
        elementId: string,
    ) => {
        createChangeHandler(setter)(clamp(current + delta, min, max), elementId);
    };

    const selectedChatApiKey = chatApiKeys.find(({ id }) => id === activeSelectedChatApiKeyId) ?? chatApiKeys[0];
    const pendingDeleteKey = chatApiKeys.find(({ id }) => id === pendingDeleteKeyId);
    const uiSelectedChatApiKeyId = selectedChatApiKey?.id ?? "";
    const modelProviderForDisplay = newChatModelSource === "local"
        ? newLocalLlmProvider === "ollama" ? "ollama" : "openai"
        : selectedChatApiKey?.provider;

    useEffect(() => {
        const nextSelectedId = chatApiKeys.some(({ id }) => id === selectedChatApiKeyId)
            ? selectedChatApiKeyId
            : chatApiKeys[0]?.id ?? "";
        setActiveSelectedChatApiKeyId(nextSelectedId);
    }, [chatApiKeys, selectedChatApiKeyId]);

    // Fetch live models whenever the selected key changes. A switch discards the
    // load in flight, so wait for it to settle; a rejected switch rolls back
    // without changing `activeConnectionId`, and only `switchPending` reruns this.
    useEffect(() => {
        if (switchPending) return undefined;
        const requestId = modelFetchRequestIdRef.current + 1;
        modelFetchRequestIdRef.current = requestId;
        const controller = new AbortController();
        const connectionId = getActiveConnectionIdGlobal();
        const epoch = getConnectionEpoch();
        const isCurrent = () => requestId === modelFetchRequestIdRef.current
            && !controller.signal.aborted
            && getActiveConnectionIdGlobal() === connectionId
            && getConnectionEpoch() === epoch;
        modelFetchAbortRef.current = controller;

        const fetchLocalModels = async () => {
            if (!isCurrent() || (connectionId !== null && connectionId !== prefixConnectionId)) return;
            if (newChatModelSource === "api-key" && !selectedChatApiKey) {
                setModelDisplayNames([]);
                setModelsMessage("Enter your API key to load live models.");
                setIsLoadingModels(false);
                setLoadingChatApiKeyId("");
                modelFetchAbortRef.current = null;
                return;
            }

            setIsLoadingModels(true);
            setLoadingChatApiKeyId(newChatModelSource === "api-key" ? selectedChatApiKey?.id ?? "" : "");
            setModelsMessage(newChatModelSource === "local"
                ? `Loading local ${LOCAL_LLM_LABELS[newLocalLlmProvider]} models...`
                : "Loading live models for the selected key...");

            try {
                const result = await fetch("/api/chat/models", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(newChatModelSource === "local"
                        ? {
                            source: "local",
                            localProvider: newLocalLlmProvider,
                            endpoint: newLocalLlmEndpoint,
                        }
                        : {
                            source: "api-key",
                            key: selectedChatApiKey?.key,
                        }),
                    signal: controller.signal,
                });

                if (!isCurrent()) return;

                if (result.ok) {
                    const { models } = await result.json();
                    if (!isCurrent()) return;

                    modelResultsConnectionRef.current = { id: connectionId, epoch };
                    setModelDisplayNames(models);
                    setModelsMessage(models.length > 0
                        ? newChatModelSource === "local"
                            ? `${models.length} local ${LOCAL_LLM_LABELS[newLocalLlmProvider]} models loaded.`
                            : `${models.length} live models loaded for ${selectedChatApiKey ? getProviderDisplayName(selectedChatApiKey.provider) : "selected provider"}.`
                        : newChatModelSource === "local"
                            ? `No local ${LOCAL_LLM_LABELS[newLocalLlmProvider]} models were returned.`
                            : "No live models were returned for this key.");
                } else {
                    const { error } = await result.json().catch(() => ({ error: "" }));
                    if (!isCurrent()) return;

                    setModelDisplayNames([]);
                    setModelsMessage(error || (newChatModelSource === "local"
                        ? "Could not connect to local server. Check the URL and click reload."
                        : "Could not load live models for this key. Check the key and try again."));
                }
            } catch (error) {
                if (error instanceof DOMException && error.name === "AbortError") return;
                if (!isCurrent()) return;
                setModelDisplayNames([]);
                setModelsMessage(newChatModelSource === "local"
                    ? "Could not connect to local server. Check the URL and click reload."
                    : "Could not load live models for this key. Check the key and try again.");
            } finally {
                if (requestId === modelFetchRequestIdRef.current) {
                    setIsLoadingModels(false);
                    setIsManualLocalModelLoad(false);
                    setLoadingChatApiKeyId("");
                    modelFetchAbortRef.current = null;
                }
            }
        };

        const timeoutId = setTimeout(() => fetchLocalModels(), 300);

        return () => {
            clearTimeout(timeoutId);
            controller.abort();
        };
    }, [selectedChatApiKey, newChatModelSource, newLocalLlmProvider, newLocalLlmEndpoint, modelLoadNonce, activeConnectionId, prefixConnectionId, switchPending]);

    // Auto-select the best model once the list loads after a key/source change.
    useEffect(() => {
        const resultConnection = modelResultsConnectionRef.current;
        if (modelDisplayNames.length === 0 || !resultConnection
            || resultConnection.id !== getActiveConnectionIdGlobal()
            || resultConnection.epoch !== getConnectionEpoch()) return;
        const currentSourceKey = newChatModelSource === "local" ? newLocalLlmProvider : "api-key";
        // Prefer the stored preference for this source (migrating legacy unprefixed OpenAI IDs);
        // fall back to the first available model.
        const storedModel = perSourceModels[currentSourceKey] ?? "";
        const nextModel = selectStoredModel(storedModel, modelDisplayNames);
        if (nextModel !== latestModelRef.current) {
            setNewModel(nextModel);
            setModel(nextModel);
            const next = { ...perSourceModels, [currentSourceKey]: nextModel };
            setPerSourceModels(next);
            localStorage.setItem("perSourceModels", JSON.stringify(next));
            localStorage.setItem("model", nextModel);
        }
        // chatModelSource / localLlmProvider / selectedChatApiKey are stable by the time
        // modelDisplayNames is populated — no need to add them as deps.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [modelDisplayNames]);

    useEffect(() => {
        setNewRunDefaultQuery(runDefaultQuery);
        setNewDefaultQuery(defaultQuery);
        setNewTimeout(timeoutValue);
        setNewLimit(limit);
        setNewExpansionLimit(expansionLimit);
        setNewSecretKey(secretKey);
        setNewRefreshInterval(refreshInterval);
        setNewMaxTabs(maxTabs);
        setNewGraphsSortOrder(graphsSortOrder);
        setNewMaxSavedMessages(maxSavedMessages);
        setNewCaptionsKeys(captionsKeys);
        setNewShowPropertyKeyPrefix(showPropertyKeyPrefix);
        setNewCypherOnly(cypherOnly);
        setNewColumnWidth(columnWidth);
        setNewRowHeight(rowHeight);
        setNewRowHeightExpandMultiple(rowHeightExpandMultiple);
        setNewMaxItemsForSearch(maxItemsForSearch);
        setNewChatModelSource(chatModelSource);
        setNewLocalLlmProvider(localLlmProvider);
        setNewLocalLlmEndpoint(localLlmEndpoint);
        // Batched with the draft copies above, so the page never reports ready while a field still shows a default.
        setDraftsReady(settingsLoaded);
    }, [settingsLoaded, runDefaultQuery, defaultQuery, timeoutValue, limit, expansionLimit, secretKey, setNewRunDefaultQuery, setNewDefaultQuery, setNewTimeout, setNewLimit, setNewExpansionLimit, setNewSecretKey, setNewRefreshInterval, refreshInterval, setNewMaxTabs, maxTabs, setNewGraphsSortOrder, graphsSortOrder, setNewMaxSavedMessages, maxSavedMessages, setNewCaptionsKeys, captionsKeys, setNewShowPropertyKeyPrefix, showPropertyKeyPrefix, setNewCypherOnly, cypherOnly, setNewColumnWidth, columnWidth, setNewRowHeight, setNewRowHeightExpandMultiple, rowHeightExpandMultiple, setNewMaxItemsForSearch, maxItemsForSearch, chatModelSource, localLlmProvider, localLlmEndpoint, setNewChatModelSource, setNewLocalLlmProvider, setNewLocalLlmEndpoint, rowHeight]);

    // Kept apart from the effect above: auto-selecting a model after a list loads changes the saved
    // model, and re-running that effect would discard unsaved provider/endpoint edits and the key editor.
    useEffect(() => {
        setNewModel(model);
    }, [model, setNewModel]);

    useEffect(() => {
        setHasChanges(
            newTimeout !== timeoutValue ||
            newLimit !== limit ||
            newExpansionLimit !== expansionLimit ||
            newDefaultQuery !== defaultQuery ||
            newRunDefaultQuery !== runDefaultQuery ||
            refreshInterval !== newRefreshInterval ||
            newMaxTabs !== maxTabs ||
            newGraphsSortOrder !== graphsSortOrder ||
            newMaxSavedMessages !== maxSavedMessages ||
            !areCaptionKeysEqual(newCaptionsKeys, captionsKeys) ||
            newShowPropertyKeyPrefix !== showPropertyKeyPrefix ||
            newCypherOnly !== cypherOnly ||
            newColumnWidth !== columnWidth ||
            newRowHeight !== rowHeight ||
            newRowHeightExpandMultiple !== rowHeightExpandMultiple ||
            newMaxItemsForSearch !== maxItemsForSearch ||
            newChatModelSource !== chatModelSource ||
            newLocalLlmProvider !== localLlmProvider ||
            newLocalLlmEndpoint !== localLlmEndpoint ||
            newModel !== model
        );
    }, [defaultQuery, limit, newDefaultQuery, newLimit, expansionLimit, newExpansionLimit, newRunDefaultQuery, newTimeout, runDefaultQuery, setHasChanges, timeoutValue, refreshInterval, newRefreshInterval, maxTabs, newMaxTabs, graphsSortOrder, newGraphsSortOrder, newMaxSavedMessages, maxSavedMessages, newCaptionsKeys, captionsKeys, newShowPropertyKeyPrefix, showPropertyKeyPrefix, newCypherOnly, cypherOnly, newColumnWidth, columnWidth, newRowHeight, rowHeight, newRowHeightExpandMultiple, rowHeightExpandMultiple, newMaxItemsForSearch, maxItemsForSearch, newChatModelSource, chatModelSource, newLocalLlmProvider, localLlmProvider, newLocalLlmEndpoint, localLlmEndpoint, newModel, model]);

    const handleSubmit = useCallback((e?: React.FormEvent<HTMLFormElement>) => {
        e?.preventDefault();

        if (newMaxSavedMessages < 5 || newMaxSavedMessages > 10) {
            toast({
                title: "Invalid Input",
                description: "Please set 'Store latest interactions' between 5 and 10.",
                variant: "destructive",
            });
            return;
        }

        saveSettings();
    }, [newMaxSavedMessages, saveSettings, toast]);

    const navigateBack = useCallback((e: KeyboardEvent) => {
        if (e.key === "Escape") {
            e.preventDefault();

            if (hasChanges) {
                getQuerySettingsNavigationToast(toast, () => {
                    handleSubmit();
                    router.back();
                }, () => {
                    handleDiscardSettings();
                    router.back();
                });
            } else {
                router.back();
            }
        }
    }, [hasChanges, toast, handleSubmit, router, handleDiscardSettings]);

    useEffect(() => {
        window.addEventListener("keydown", navigateBack);

        return () => {
            window.removeEventListener("keydown", navigateBack);
        };
    }, [hasChanges, navigateBack]);

    const handleScrollTo = (elementId?: string) => {
        if (elementId) {
            // Find the element by ID and scroll to it
            setTimeout(() => {
                const el = document.getElementById(elementId);
                if (el) {
                    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
            }, 0);
        } else {
            scrollableContainerRef.current?.scrollIntoView();
        }
    };

    // Generic function to handle input changes with scroll
    const createChangeHandler = <T,>(setter: (value: T) => void) => (value: T, elementId?: string) => {
        setter(value);
        handleScrollTo(elementId);
    };

    // Handle numeric inputs with infinity support (for timeout and limit)
    const handleInfinityNumberChange = (
        setter: (value: number) => void,
        inputValue: string,
        elementId: string,
        replacements: string[] = []
    ) => {
        let cleanValue = inputValue.replace('∞', '');
        replacements.forEach(replacement => {
            cleanValue = cleanValue.replace(replacement, '');
        });

        const value = parseInt(cleanValue, 10);

        if (!value) {
            createChangeHandler(setter)(0, elementId);
            return;
        }

        if (value < 0 || Number.isNaN(value)) return;

        createChangeHandler(setter)(value, elementId);
    };

    const handleModelChange = (modelValue: string) => {
        setNewModel(modelValue);
    };

    const handleModelSourceChange = (source: ChatModelSource) => {
        if (source === newChatModelSource) return;
        setNewChatModelSource(source);
        // Switching away from local — revert any unsaved provider/endpoint changes
        if (source !== "local") {
            setNewLocalLlmProvider(localLlmProvider);
            setNewLocalLlmEndpoint(localLlmEndpoint);
        }
        const targetKey = source === "local" ? localLlmProvider : "api-key";
        const nextModel = perSourceModels[targetKey] ?? "";
        setNewModel(nextModel);
        setModelDisplayNames([]);
        setModelsMessage(source === "local" ? "Loading local models..." : "Select a saved API key to load live models.");
        setModelLoadNonce(nonce => nonce + 1);
    };

    const handleLocalProviderChange = (provider: LocalLlmProvider) => {
        setNewLocalLlmProvider(provider);
        setNewLocalLlmEndpoint(LOCAL_LLM_ENDPOINTS[provider]);
        setModelDisplayNames([]);
        const nextModel = perSourceModels[provider] ?? "";
        setNewModel(nextModel);
        setModelsMessage(`Loading local ${LOCAL_LLM_LABELS[provider]} models...`);
        setModelLoadNonce(nonce => nonce + 1);
    };

    const handleLocalEndpointChange = (endpoint: string) => {
        setNewLocalLlmEndpoint(endpoint);
        setModelDisplayNames([]);
        setIsManualLocalModelLoad(false);
        setModelsMessage("Update the endpoint to reload local models.");
    };

    const reloadLocalModels = () => {
        setIsManualLocalModelLoad(true);
        setModelLoadNonce(nonce => nonce + 1);
    };

    const maskKey = (key: string) => {
        if (key.length <= 10) return "••••••••";
        return `${key.slice(0, 6)}••••••••${key.slice(-4)}`;
    };

    const persistChatApiKeys = async (
        update: (current: ChatKeyState) => ChatKeyState,
        isCurrent: () => boolean = () => true,
    ): Promise<"saved" | "failed" | "superseded"> => {
        // `serverEncrypt` binds the ciphertext to the connection behind the
        // request, while the storage prefix is resolved only once the promise
        // settles. If the user switches connections in between, writing would
        // file a blob bound to one connection under another's key, where it can
        // never be decrypted — and would overwrite that connection's own keys.
        // The prefix alone cannot tell: an A→B→A switch restores it, so a promise
        // that settles after the round trip would still match. The epoch only
        // moves forward, so pair the two.
        //
        // Both are still only self-consistent: the prefix follows the session,
        // which lags the pinned connection, so a switch already under way leaves
        // the prefix naming A while the request binds the blob to B — and a pair
        // captured after that point never moves again, so the checks below pass
        // and B's ciphertext lands under A's key. Refuse unless the prefix and
        // the pinned connection agree before any of it starts.
        if (prefixConnectionId !== getActiveConnectionIdGlobal()) {
            toast({
                title: "Error",
                description: "The connection is still switching. Please try again.",
                variant: "destructive",
            });
            return "failed";
        }
        const scope = getConnectionPrefix();
        const epoch = getConnectionEpoch();
        const unmountGeneration = unmountGenerationRef.current;
        const selectionGeneration = keySelectionGenerationRef.current;
        const dropReason = (): "failed" | "superseded" | null => {
            if (unmountGenerationRef.current !== unmountGeneration) {
                toast({
                    title: "Error",
                    description: "Settings closed before the API key change was saved. Please try again.",
                    variant: "destructive",
                });
                return "failed";
            }
            if (getConnectionPrefix() !== scope || getConnectionEpoch() !== epoch) {
                toast({
                    title: "Error",
                    description: "The connection changed while saving. Please try again.",
                    variant: "destructive",
                });
                return "failed";
            }
            return isCurrent() ? null : "superseded";
        };

        try {
            for (;;) {
                const dropped = dropReason();
                if (dropped) return dropped;
                const snapshot = keyStateRef.current;
                const { keys, selectedId } = update(snapshot);
                const encryptedKeys = keys.length > 0 ? await serverEncrypt(JSON.stringify(keys)) : "";
                const droppedWhileEncrypting = dropReason();
                if (droppedWhileEncrypting) return droppedWhileEncrypting;
                if (keys.length > 0 && !encryptedKeys) {
                    toast({
                        title: "Error",
                        description: "Could not encrypt API keys. Please try again.",
                        variant: "destructive",
                    });
                    return "failed";
                }
                // Only a changed key list needs new ciphertext. Recompute the
                // selection separately if it changed while encryption ran.
                const latest = keyStateRef.current;
                if (latest.keys !== snapshot.keys) continue;
                const selectedApiKey = pickCommittedChatApiKey(
                    { keys, selectedId },
                    snapshot,
                    latest,
                    update,
                    keySelectionGenerationRef.current !== selectionGeneration,
                );
                const nextSelectedId = selectedApiKey?.id ?? "";
                if (keys.length > 0) {
                    setConnectionItem(CHAT_API_KEYS_STORAGE_KEY, encryptedKeys);
                } else {
                    removeConnectionItem(CHAT_API_KEYS_STORAGE_KEY);
                }
                // The legacy single-key setting is superseded once this connection
                // has its own list — but only if the value is ours to drop. A
                // server-encrypted one may belong to another connection, which the
                // loader deliberately preserves so switching back recovers it.
                const legacySecretKey = localStorage.getItem("secretKey");
                if (legacySecretKey && !looksServerEncrypted(legacySecretKey)) {
                    localStorage.removeItem("secretKey");
                }

                persistSelectedChatApiKeyId(nextSelectedId);
                keyStateRef.current = { keys, selectedId: nextSelectedId };
                setChatApiKeys(keys);
                setSelectedChatApiKeyId(nextSelectedId);
                setSecretKey(selectedApiKey?.key ?? "");
                return "saved";
            }
        } catch (error) {
            console.error('Failed to encrypt API keys:', error);
            toast({
                title: "Error",
                description: "Could not encrypt API keys. Please try again.",
                variant: "destructive",
            });
            return "failed";
        }
    };

    const handleSaveKey = async () => {
        if (isAddingKey) return;

        const trimmedKey = keyInput.trim();
        if (!trimmedKey) return;

        setIsAddingKey(true);
        try {
            const provider = detectProviderFromApiKey(trimmedKey);
            const providerName = provider === "unknown" ? "LLM" : getProviderDisplayName(provider);
            const id = crypto.randomUUID();
            const createdAt = Date.now();
            const saved = await persistChatApiKeys(({ keys }) => ({
                keys: [
                    ...keys,
                    {
                        id,
                        label: `${providerName} key ${keys.filter(item => item.provider === provider).length + 1}`,
                        key: trimmedKey,
                        provider,
                        createdAt,
                    },
                ],
                selectedId: id,
            }));
            if (saved === "saved") {
                setKeyInput("");
            }
        } finally {
            setIsAddingKey(false);
        }
    };

    const handleSelectKey = (id: string) => {
        if (isLoadingModels && id === loadingChatApiKeyId) return;
        modelFetchRequestIdRef.current += 1;
        modelFetchAbortRef.current?.abort();
        setActiveSelectedChatApiKeyId(id);
        const selectedApiKey = getSelectedChatApiKey(chatApiKeys, id);
        const nextSelectedId = selectedApiKey?.id ?? "";
        keySelectionGenerationRef.current += 1;
        keyStateRef.current = { ...keyStateRef.current, selectedId: nextSelectedId };
        setSelectedChatApiKeyId(nextSelectedId);
        setSecretKey(selectedApiKey?.key ?? "");
        const restoredKeyModel = perSourceModels["api-key"] ?? "";
        setModel(restoredKeyModel);
        setNewModel(restoredKeyModel);
        // Validate model name before persisting — avoids storing accidentally-tainted values
        const safeModel = /^[a-zA-Z0-9._:\-/]{1,128}$/.test(restoredKeyModel) ? restoredKeyModel : "";
        if (safeModel) {
            localStorage.setItem("model", safeModel);
        } else {
            localStorage.removeItem("model");
        }
        persistSelectedChatApiKeyId(nextSelectedId);
        setModelDisplayNames([]);
        setIsLoadingModels(true);
        setLoadingChatApiKeyId(id);
        setModelsMessage("Loading live models for the selected key...");
        setModelLoadNonce(nonce => nonce + 1);
    };

    const handleEditKey = (id: string) => {
        const keyToEdit = chatApiKeys.find(item => item.id === id);
        if (!keyToEdit) return;

        editingKeyIdRef.current = id;
        editingSelectionGenerationRef.current = keySelectionGenerationRef.current;
        editGenerationRef.current += 1;
        setEditingKeyId(id);
        setEditingKeyValue(keyToEdit.key);
        setIsEditInputRevealed(true);
    };

    const handleSaveEditedKey = async (id: string) => {
        const trimmedKey = editingKeyValue.trim();
        if (!trimmedKey) return;

        const provider = detectProviderFromApiKey(trimmedKey);
        const providerName = provider === "unknown" ? "LLM" : getProviderDisplayName(provider);
        // Each save attempt takes its own generation, so a newer submission of
        // the same edit supersedes an older one that is still encrypting.
        editGenerationRef.current += 1;
        const generation = editGenerationRef.current;
        const selectionChangedDuringEdit = keySelectionGenerationRef.current !== editingSelectionGenerationRef.current;
        const isCurrentEdit = () => editGenerationRef.current === generation
            && editingKeyIdRef.current === id
            && keyStateRef.current.keys.some(item => item.id === id);
        const result = await persistChatApiKeys(({ keys, selectedId }) => ({
            keys: keys.map(item => item.id === id
                ? { ...item, key: trimmedKey, provider, label: item.label || `${providerName} key` }
                : item),
            selectedId: selectionChangedDuringEdit ? selectedId : id,
        }), isCurrentEdit);
        if (result === "saved") {
            if (isCurrentEdit()) {
                editGenerationRef.current += 1;
                editingKeyIdRef.current = null;
                setEditingKeyId(null);
                setEditingKeyValue("");
            }
            return;
        }
        // Typing or saving again supersedes this save while the editor stays
        // open; warn only when the edit was closed before its save finished.
        if (result === "superseded"
            && editingKeyIdRef.current !== id
            && keyStateRef.current.keys.some(item => item.id === id)) {
            toast({
                title: "Error",
                description: "The API key edit was not saved because editing ended first. Please edit it again.",
                variant: "destructive",
            });
        }
    };

    const handleDeleteKey = async (id: string) => {
        let deletedSelectedKey = false;
        const result = await persistChatApiKeys(({ keys, selectedId }) => {
            const remainingKeys = keys.filter(item => item.id !== id);
            // The update may be re-applied to a newer key state; the last run reflects what is committed.
            deletedSelectedKey = selectedId === id;
            return {
                keys: remainingKeys,
                selectedId: deletedSelectedKey ? remainingKeys[0]?.id ?? "" : selectedId,
            };
        });
        if (result !== "saved") return;

        if (deletedSelectedKey) {
            setModel("");
            setNewModel("");
            localStorage.setItem("model", "");
        }
        if (editingKeyIdRef.current === id) {
            editGenerationRef.current += 1;
            editingKeyIdRef.current = null;
            setEditingKeyId(null);
            setEditingKeyValue("");
        }
        setVisibleKeyIds(prev => {
            const next = new Set(prev);
            next.delete(id);
            return next;
        });
    };

    const requestDeleteKey = (id: string) => {
        setPendingDeleteKeyId(id);
        setDeleteKeyDialogOpen(true);
    };

    const confirmDeleteKey = async () => {
        if (!pendingDeleteKeyId) return;
        setIsDeletingKey(true);
        try {
            await handleDeleteKey(pendingDeleteKeyId);
            setDeleteKeyDialogOpen(false);
            setPendingDeleteKeyId(null);
        } finally {
            setIsDeletingKey(false);
        }
    };

    // An edit opens in plain text without touching the saved choice, so ending it restores
    // what the user picked. Toggling during the edit masks or reveals the input and becomes that choice.
    const toggleKeyVisibility = (id: string) => {
        const isEditingKey = editingKeyId === id;
        const reveal = isEditingKey ? !isEditInputRevealed : !visibleKeyIds.has(id);
        if (isEditingKey) setIsEditInputRevealed(reveal);
        setVisibleKeyIds(prev => {
            const next = new Set(prev);
            if (reveal) {
                next.add(id);
            } else {
                next.delete(id);
            }
            return next;
        });
    };

    const handleAddCaptionKey = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();

        const caption = newCaption.trim();

        if (!caption || newCaptionsKeys.some(([key]) => key === caption)) return;

        setNewCaptionsKeys(prev => [...prev, [caption, false]]);
        setNewCaption("");
    };

    return (
        <div className="grow basis-0 w-full flex flex-col gap-2 overflow-hidden" data-testid="browserSettingsPage" aria-busy={!settingsLoaded || !draftsReady}>
            <div className="flex items-start justify-between gap-2 px-2 mobile:items-center">
                <div className="min-w-0 flex max-h-[18.5rem] flex-col gap-2 overflow-y-auto pr-1 custom-scrollbar mobile:max-h-none mobile:overflow-visible">
                    <h1 className="text-3xl font-semibold mobile:text-xl">Browser Settings</h1>
                    {/* The tab strip already names the page; on a phone the strapline is just chrome. */}
                    <p className="text-base text-muted-foreground mobile:hidden">Customize your browser experience and manage configurations</p>
                </div>
                <Tooltip>
                    <TooltipTrigger asChild>
                        <Button
                            data-testid="replayTutorial"
                            className="w-fit shrink-0 mobile:hidden"
                            variant="Primary"
                            title="Replay Tutorial"
                            onClick={replayTutorial}
                            label="Replay Tutorial"
                        >
                            <MonitorPlay />
                        </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                        <p>Replay tutorial - Go over the browser main features by following a guided tour</p>
                    </TooltipContent>
                </Tooltip>
            </div>
            <div ref={scrollableContainerRef} className="h-1 grow px-2 overflow-y-auto flex flex-col gap-2 pb-8">
                {/* Chat Section */}
                <Card className="border-border shadow-sm">
                    <CardHeader
                        data-testid="chatSectionHeader"
                        className="cursor-pointer hover:bg-muted/50 transition-colors p-2"
                        role="button"
                        tabIndex={0}
                        aria-expanded={expandedSections.chat}
                        onClick={() => toggleSection('chat')}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleSection('chat'); } }}
                    >
                        <div className="flex items-center justify-between">
                            <div className="space-y-1.5">
                                <CardTitle className="text-2xl font-semibold mobile:text-xl">Chat</CardTitle>
                                <CardDescription className="text-sm">Chat Panel Settings</CardDescription>
                            </div>
                            <ChevronRight className={cn("h-5 w-5 transition-transform duration-200", expandedSections.chat && "rotate-90")} />
                        </div>
                    </CardHeader>
                    {expandedSections.chat && (
                        <CardContent>
                            <div className="flex flex-col gap-2">
                                <form onSubmit={handleSubmit} className="flex flex-col gap-2 p-2 bg-muted/10 rounded-lg">
                                    {/* eslint-disable-next-line jsx-a11y/label-has-associated-control */}
                                    <label htmlFor="maxSaveMessagesInput" className="text-sm font-medium whitespace-nowrap">Store latest interactions (per graph) [5..10]</label>
                                    <Input
                                        id="maxSaveMessagesInput"
                                        data-testid="maxSaveMessagesInput"
                                        type="text"
                                        value={newMaxSavedMessages}
                                        onChange={(e) => {
                                            const numberValue = Number(e.target.value || "0");

                                            if (Number.isNaN(numberValue)) return;

                                            createChangeHandler(setNewMaxSavedMessages)(Number(e.target.value), 'maxSaveMessagesInput');
                                        }}
                                    />
                                    <button type="submit" className="hidden" aria-hidden="true" tabIndex={-1} />
                                </form>
                                <div className="overflow-hidden rounded-2xl border border-border">
                                    <div className="border-b border-border/70 p-2">
                                        <div className="flex items-start justify-between gap-3">
                                            <div>
                                                <h2 className="text-lg font-semibold tracking-tight">LLM connection</h2>
                                                <p className="text-sm text-muted-foreground">
                                                    Choose hosted models with saved keys or connect to a local model server.
                                                </p>
                                            </div>
                                            <div className="flex flex-wrap gap-2 justify-end">
                                                <div className="bg-primary/60 border border-primary/80 rounded-full px-3 py-1 text-xs font-medium text-background max-w-[18rem] truncate">
                                                    {newChatModelSource === "local"
                                                        ? `Local · ${LOCAL_LLM_LABELS[newLocalLlmProvider]}${newModel ? ` · ${newModel}` : ""}`
                                                        : `Hosted · ${selectedChatApiKey ? getProviderDisplayName(selectedChatApiKey.provider) : "No key"}${newModel ? ` · ${newModel}` : ""}`}
                                                </div>
                                                <div className="hidden rounded-full border border-border/80 bg-background/80 px-3 py-1 text-xs font-medium text-muted-foreground sm:block">
                                                    {chatApiKeys.length} saved
                                                </div>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="flex flex-col gap-4 p-2">
                                        <div className="grid gap-3 sm:grid-cols-2">
                                            {([
                                                {
                                                    value: "api-key" as const,
                                                    title: "Cloud/API key",
                                                    description: "Use OpenAI, Anthropic, Gemini, Groq, or xAI with a saved key.",
                                                    icon: Cloud,
                                                },
                                                {
                                                    value: "local" as const,
                                                    title: "Local LLM",
                                                    description: "Use a locally running Ollama or LM Studio server.",
                                                    icon: Laptop,
                                                },
                                            ]).map(({ value, title, description, icon: Icon }) => {
                                                const isSelected = newChatModelSource === value;

                                                return (
                                                    <button
                                                        key={value}
                                                        type="button"
                                                        data-testid={`chatModelSource${value === "api-key" ? "ApiKey" : "Local"}`}
                                                        aria-pressed={isSelected}
                                                        className={cn(
                                                            "rounded-xl border p-2 text-left transition-all",
                                                            isSelected ? "border-primary bg-primary/5 ring-1 ring-primary/20" : "border-border/70 bg-background/80 hover:border-primary/40"
                                                        )}
                                                        onClick={() => handleModelSourceChange(value)}
                                                    >
                                                        <span className="flex items-center gap-2 text-sm font-semibold">
                                                            <span className={cn(
                                                                "flex h-8 w-8 items-center justify-center rounded-full border",
                                                                isSelected ? "border-primary bg-primary text-background" : "border-border bg-muted/40 text-muted-foreground"
                                                            )}>
                                                                <Icon className="h-4 w-4" />
                                                            </span>
                                                            {title}
                                                        </span>
                                                        <span className="mt-2 block text-xs text-muted-foreground">{description}</span>
                                                    </button>
                                                );
                                            })}
                                        </div>

                                        <div className="flex flex-col gap-3">
                                            {newChatModelSource === "api-key" ? (
                                                <>
                                                    <div className="rounded-xl border border-border/70 bg-background/80 p-3">
                                                        <div className="flex items-center gap-2">
                                                            <label htmlFor="secretKeyInput" className="text-sm font-medium">Add an API key</label>
                                                            <Tooltip>
                                                                <TooltipTrigger asChild>
                                                                    <button
                                                                        type="button"
                                                                        data-testid="chatApiKeyProvidersInfo"
                                                                        className="inline-flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                                                                        aria-label="Supported API key providers"
                                                                    >
                                                                        <Info className="h-3.5 w-3.5" />
                                                                    </button>
                                                                </TooltipTrigger>
                                                                <TooltipContent className="max-w-64 text-xs leading-relaxed">
                                                                    Supported hosted keys: OpenAI, Anthropic, Gemini, Groq, Cohere, xAI, and DeepSeek.
                                                                </TooltipContent>
                                                            </Tooltip>
                                                        </div>
                                                        <div className="mt-2 flex gap-2">
                                                            <div className="flex-1 relative">
                                                                <Input
                                                                    data-testid="chatApiKeyInput"
                                                                    className="w-full h-full font-mono text-xs"
                                                                    id="secretKeyInput"
                                                                    type={showNewKeyInput ? "text" : "password"}
                                                                    placeholder="Paste one provider key..."
                                                                    value={keyInput}
                                                                    onChange={(e) => setKeyInput(e.target.value)}
                                                                />
                                                                <button
                                                                    type="button"
                                                                    data-testid="toggleNewKeyVisibilityButton"
                                                                    className="absolute right-2 top-1/2 transform -translate-y-1/2"
                                                                    onClick={() => setShowNewKeyInput(!showNewKeyInput)}
                                                                    title={showNewKeyInput ? "Hide" : "Show"}
                                                                >
                                                                    {showNewKeyInput ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                                                                </button>
                                                            </div>
                                                            <Button
                                                                type="button"
                                                                variant="Primary"
                                                                className="p-2"
                                                                data-testid="addChatApiKeyButton"
                                                                onClick={handleSaveKey}
                                                                disabled={isAddingKey}
                                                                label="Add"
                                                            >
                                                                {isAddingKey
                                                                    ? <Loader2 className="h-4 w-4 animate-spin" />
                                                                    : <PlusCircle className="h-4 w-4" />}
                                                            </Button>
                                                        </div>
                                                        <p className="mt-2 text-xs text-muted-foreground">
                                                            One input, many keys. Pick a saved key below to refresh the model list.
                                                        </p>
                                                    </div>

                                                    <div className={cn(
                                                        "flex flex-col gap-2",
                                                        chatApiKeys.length > 3 && "max-h-[15rem] overflow-y-scroll pr-1 custom-scrollbar"
                                                    )}>
                                                        {chatApiKeys.length === 0 && (
                                                            <div className="rounded-xl border border-dashed border-border bg-background/60 p-4 text-sm text-muted-foreground">
                                                                Enter your key to load the models.
                                                            </div>
                                                        )}

                                                        {chatApiKeys.map((apiKey) => {
                                                            const isSelected = apiKey.id === uiSelectedChatApiKeyId;
                                                            const isVisible = visibleKeyIds.has(apiKey.id);
                                                            const providerName = apiKey.provider === "unknown" ? "Unknown provider" : getProviderDisplayName(apiKey.provider);
                                                            const isEditing = editingKeyId === apiKey.id;
                                                            const isKeyShown = isEditing ? isEditInputRevealed : isVisible;
                                                            const isLoadingKey = loadingChatApiKeyId === apiKey.id;

                                                            return (
                                                                <div
                                                                    key={apiKey.id}
                                                                    data-testid="chatApiKeyCard"
                                                                    data-api-key-id={apiKey.id}
                                                                    className={cn(
                                                                        "group rounded-xl border bg-background/80 p-2 text-left transition-all",
                                                                        isLoadingKey ? "cursor-wait" : "cursor-pointer",
                                                                        isSelected ? "border-primary bg-primary/5 shadow-sm ring-1 ring-primary/20" : "border-border/70 hover:border-primary/40"
                                                                    )}
                                                                >
                                                                    <div className="flex w-full items-start gap-2 text-left">
                                                                        <button
                                                                            type="button"
                                                                            data-testid="selectChatApiKeyButton"
                                                                            aria-pressed={isSelected}
                                                                            aria-label={`Select ${providerName} API key`}
                                                                            className={cn(
                                                                                "mt-0.5 flex h-8 w-8 items-center justify-center rounded-full border transition-colors",
                                                                                isSelected ? "border-primary bg-primary text-background" : "border-border bg-muted/40 text-muted-foreground hover:border-primary/40"
                                                                            )}
                                                                            onClick={() => handleSelectKey(apiKey.id)}
                                                                            disabled={isLoadingKey}
                                                                        >
                                                                            {isLoadingKey ? <Loader2 className="h-4 w-4 animate-spin" /> : isSelected ? <CheckCircle2 className="h-4 w-4" /> : <KeyRound className="h-4 w-4" />}
                                                                        </button>
                                                                        <div className="min-w-0 flex-1">
                                                                            <div className="block w-full text-left">
                                                                                <div className="flex justify-between items-center gap-1">
                                                                                    <span className="block text-sm font-semibold">{providerName}</span>
                                                                                    <div className="flex gap-2 pl-11">
                                                                                        <button
                                                                                            type="button"
                                                                                            data-testid="toggleChatApiKeyVisibilityButton"
                                                                                            className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                                                                            onClick={(event) => {
                                                                                                event.stopPropagation();
                                                                                                toggleKeyVisibility(apiKey.id);
                                                                                            }}
                                                                                        >
                                                                                            {isKeyShown ? <EyeOff className="mr-1 inline h-3.5 w-3.5" /> : <Eye className="mr-1 inline h-3.5 w-3.5" />}
                                                                                            {isKeyShown ? "Hide" : "Show"}
                                                                                        </button>
                                                                                        <button
                                                                                            type="button"
                                                                                            data-testid="editChatApiKeyButton"
                                                                                            className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                                                                            onClick={(event) => {
                                                                                                event.stopPropagation();
                                                                                                if (isEditing) {
                                                                                                    handleCancelEditKey();
                                                                                                } else {
                                                                                                    handleEditKey(apiKey.id);
                                                                                                }
                                                                                            }}
                                                                                        >
                                                                                            <Pencil className="mr-1 inline h-3.5 w-3.5" />
                                                                                            {isEditing ? "Cancel edit" : "Edit"}
                                                                                        </button>
                                                                                        <button
                                                                                            type="button"
                                                                                            data-testid="deleteChatApiKeyButton"
                                                                                            className="rounded-md border border-destructive/30 px-2 py-1 text-xs text-destructive transition-colors hover:bg-destructive/10"
                                                                                            onClick={(event) => {
                                                                                                event.stopPropagation();
                                                                                                requestDeleteKey(apiKey.id);
                                                                                            }}
                                                                                        >
                                                                                            <Trash2 className="mr-1 inline h-3.5 w-3.5" />
                                                                                            Delete
                                                                                        </button>
                                                                                    </div>
                                                                                </div>
                                                                                {apiKey.id === uiSelectedChatApiKeyId && perSourceModels["api-key"] && (
                                                                                    <span className="mt-0.5 block truncate text-xs font-medium text-primary/80">
                                                                                        {perSourceModels["api-key"]}
                                                                                    </span>
                                                                                )}
                                                                                {isEditing ? (
                                                                                    <form
                                                                                        onSubmit={(event) => {
                                                                                            event.preventDefault();
                                                                                            event.stopPropagation();
                                                                                            void handleSaveEditedKey(apiKey.id);
                                                                                        }}
                                                                                        className="mt-1 flex gap-2"
                                                                                        onClick={(event) => event.stopPropagation()}
                                                                                        onKeyDown={(event) => event.stopPropagation()}
                                                                                    >
                                                                                        <Input
                                                                                            data-testid="chatApiKeyEditInput"
                                                                                            className="flex-1 font-mono text-xs"
                                                                                            type={isEditInputRevealed ? "text" : "password"}
                                                                                            spellCheck={false}
                                                                                            autoComplete="off"
                                                                                            value={editingKeyValue}
                                                                                            onChange={(e) => {
                                                                                                editGenerationRef.current += 1;
                                                                                                setEditingKeyValue(e.target.value);
                                                                                            }}
                                                                                        />
                                                                                        <button
                                                                                            type="submit"
                                                                                            data-testid="saveEditedChatApiKeyButton"
                                                                                            className="rounded-md border border-primary bg-primary px-2 py-1 text-xs font-medium text-background transition-colors hover:bg-primary/90"
                                                                                        >
                                                                                            Save
                                                                                        </button>
                                                                                    </form>
                                                                                ) : (
                                                                                    <span data-testid="chatApiKeyValue" className="block truncate font-mono text-xs text-muted-foreground">
                                                                                        {isVisible ? apiKey.key : maskKey(apiKey.key)}
                                                                                    </span>
                                                                                )}
                                                                            </div>
                                                                        </div>
                                                                    </div>
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                </>
                                            ) : (
                                                <div className="rounded-xl border border-border/70 bg-background/80 p-3">
                                                    <div className="grid gap-3 sm:grid-cols-2">
                                                        {(["ollama", "lmstudio"] as const).map(provider => {
                                                            const isSelected = newLocalLlmProvider === provider;

                                                            return (
                                                                <button
                                                                    key={provider}
                                                                    type="button"
                                                                    data-testid={`localLlmProvider${provider === "ollama" ? "Ollama" : "LmStudio"}`}
                                                                    aria-pressed={isSelected}
                                                                    className={cn(
                                                                        "rounded-lg border p-3 text-left transition-all",
                                                                        isSelected ? "border-primary bg-primary/5 ring-1 ring-primary/20" : "border-border/70 hover:border-primary/40"
                                                                    )}
                                                                    onClick={() => handleLocalProviderChange(provider)}
                                                                >
                                                                    <span className="flex items-center gap-2 text-sm font-semibold">
                                                                        <Server className="h-4 w-4" />
                                                                        {LOCAL_LLM_LABELS[provider]}
                                                                    </span>
                                                                    <span className="mt-1 block text-xs text-muted-foreground">
                                                                        {provider === "ollama"
                                                                            ? "Reads models from /api/tags on your Ollama server."
                                                                            : "Reads models from the OpenAI-compatible /v1/models endpoint."}
                                                                    </span>
                                                                    {perSourceModels[provider] && (
                                                                        <span className="mt-1 block truncate text-xs font-medium text-primary/80">
                                                                            {perSourceModels[provider]}
                                                                        </span>
                                                                    )}
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                    <label htmlFor="localLlmEndpoint" className="mt-4 block text-sm font-medium">Local server URL</label>
                                                    <div className="mt-2 flex gap-2">
                                                        <Input
                                                            id="localLlmEndpoint"
                                                            data-testid="localLlmEndpointInput"
                                                            className="flex-1 font-mono text-xs"
                                                            value={newLocalLlmEndpoint}
                                                            placeholder={LOCAL_LLM_ENDPOINTS[newLocalLlmProvider]}
                                                            onChange={(event) => handleLocalEndpointChange(event.target.value)}
                                                        />
                                                        <Button
                                                            type="button"
                                                            variant="Primary"
                                                            data-testid="localLlmLoadButton"
                                                            className="h-10 w-10 shrink-0 justify-center p-0"
                                                            onClick={reloadLocalModels}
                                                            title="Load"
                                                            isLoading={isManualLocalModelLoad && isLoadingModels}
                                                        >
                                                            <RotateCcw className="h-4 w-4" />
                                                        </Button>
                                                    </div>
                                                    <p className="mt-2 text-xs text-muted-foreground">
                                                        Ollama defaults to http://localhost:11434. LM Studio defaults to http://localhost:1234/v1.
                                                    </p>
                                                </div>
                                            )}
                                        </div>

                                        <div className="flex min-w-0 flex-col gap-3">
                                            <div className="rounded-xl border border-border/70 bg-background/80 p-3">
                                                <div className="mb-2 flex items-center justify-between gap-2">
                                                    <label className="text-sm font-medium">
                                                        {isLoadingModels ? "Live models" : "Model"}
                                                    </label>
                                                    <span data-testid="modelsStatusMessage" className="flex items-center gap-1 text-xs text-muted-foreground">
                                                        {isLoadingModels && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                                                        {modelsMessage}
                                                    </span>
                                                </div>
                                                <ModelSelector
                                                    models={modelDisplayNames}
                                                    selectedModel={newModel}
                                                    onModelSelect={handleModelChange}
                                                    provider={modelProviderForDisplay}
                                                    isLoading={isLoadingModels}
                                                    disabled={newChatModelSource === "api-key" && !selectedChatApiKey}
                                                />
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </CardContent>
                    )}
                </Card>

                {/* Graph Info Section */}
                <Card className="border-border shadow-sm">
                    <CardHeader
                        data-testid="graphInfoSectionHeader"
                        className="cursor-pointer hover:bg-muted/50 transition-colors p-2"
                        role="button"
                        tabIndex={0}
                        aria-expanded={expandedSections.graphInfo}
                        onClick={() => toggleSection('graphInfo')}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleSection('graphInfo'); } }}
                    >
                        <div className="flex items-center justify-between">
                            <div className="space-y-1.5">
                                <CardTitle className="text-2xl font-semibold mobile:text-xl">Graph Info</CardTitle>
                                <CardDescription className="text-sm">Configure graph visualization and data refresh settings</CardDescription>
                            </div>
                            <ChevronRight className={cn("h-5 w-5 transition-transform duration-200", expandedSections.graphInfo && "rotate-90")} />
                        </div>
                    </CardHeader>
                    {expandedSections.graphInfo && (
                        <CardContent>
                            <div className="flex flex-col sm:flex-row gap-2">
                                {/* Max Items For Search */}
                                <div className="basis-0 grow flex flex-col sm:flex-row sm:justify-between sm:items-start gap-2 p-2 bg-muted/10 rounded-lg">
                                    <div className="flex flex-col gap-2 flex-1">
                                        {/* eslint-disable-next-line jsx-a11y/label-has-associated-control */}
                                        <label id="maxItemsForSearchLabel" htmlFor="maxItemsForSearch" className="text-lg font-semibold">Max Items For Search</label>
                                        <p className="text-sm text-muted-foreground">
                                            Set the maximum number of items before search display.
                                        </p>
                                    </div>
                                    <div className="w-full sm:w-64">
                                        <div className="flex items-center gap-2">
                                            <button
                                                type="button"
                                                aria-label="Decrease max items for search"
                                                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background hover:bg-muted"
                                                onClick={() => nudgeSlider(newMaxItemsForSearch, -1, 10, 50, setNewMaxItemsForSearch, "maxItemsForSearch")}
                                            >
                                                <Minus className="h-4 w-4" />
                                            </button>
                                            <Slider
                                                id="maxItemsForSearch"
                                                aria-labelledby="maxItemsForSearchLabel"
                                                className="w-full"
                                                min={10}
                                                max={50}
                                                type="items"
                                                value={[newMaxItemsForSearch]}
                                                onValueChange={(value) => createChangeHandler(setNewMaxItemsForSearch)(value[value.length - 1], "maxItemsForSearch")}
                                            />
                                            <button
                                                type="button"
                                                aria-label="Increase max items for search"
                                                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background hover:bg-muted"
                                                onClick={() => nudgeSlider(newMaxItemsForSearch, 1, 10, 50, setNewMaxItemsForSearch, "maxItemsForSearch")}
                                            >
                                                <Plus className="h-4 w-4" />
                                            </button>
                                        </div>
                                        <div className="flex justify-between text-xs text-muted-foreground mt-2">
                                            <span>10 Items</span>
                                            <span>50 Items</span>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </CardContent>
                    )}
                </Card>

                {/* Query Execution Section */}
                <Card className="border-border shadow-sm">
                    <CardHeader
                        data-testid="queryExecutionSectionHeader"
                        className="cursor-pointer hover:bg-muted/50 transition-colors p-2"
                        role="button"
                        tabIndex={0}
                        aria-expanded={expandedSections.queryExecution}
                        onClick={() => toggleSection('queryExecution')}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleSection('queryExecution'); } }}
                    >
                        <div className="flex items-center justify-between">
                            <div className="space-y-1.5">
                                <CardTitle className="text-2xl font-semibold mobile:text-xl">Query Execution</CardTitle>
                                <CardDescription className="text-sm">Control query execution behavior and performance limits</CardDescription>
                            </div>
                            <ChevronRight className={cn("h-5 w-5 transition-transform duration-200", expandedSections.queryExecution && "rotate-90")} />
                        </div>
                    </CardHeader>
                    {expandedSections.queryExecution && (
                        <CardContent>
                            <form onSubmit={handleSubmit} className="flex flex-col gap-2">
                                {/* The two columns each have a wider min-content size than a phone, so stack them. */}
                                <div className="flex gap-2 mobile:flex-col mobile:[&>div]:basis-auto mobile:[&>div]:grow-0">
                                    {/* Timeout Setting */}
                                    <div className="flex-1 basis-0 flex flex-col items-center sm:flex-row sm:justify-between gap-2 p-2 bg-muted/10 rounded-lg">
                                        <div className="flex flex-col gap-2 flex-1">
                                            <h3 className="text-lg font-semibold">Timeout</h3>
                                            <p className="text-sm text-muted-foreground">
                                                Define the query timeout for the DB.
                                                <a
                                                    className="underline underline-offset-2 ml-2 text-primary hover:text-primary/80"
                                                    href="https://docs.falkordb.com/configuration.html#query-configurations"
                                                    target="_blank"
                                                    rel="noreferrer"
                                                >
                                                    Learn more
                                                </a>
                                            </p>
                                        </div>
                                        <Input
                                            id="timeoutInput"
                                            className="text-center w-full sm:w-48"
                                            value={newTimeout === 0 ? "∞" : `${newTimeout} seconds`}
                                            onChange={(e) => handleInfinityNumberChange(setNewTimeout, e.target.value, 'timeoutInput', [' seconds'])}
                                        />
                                    </div>

                                    {/* Limit Setting */}
                                    <div className="flex-1 basis-0 flex flex-col items-center sm:flex-row sm:justify-between gap-2 p-2 bg-muted/10 rounded-lg">
                                        <div className="flex flex-col gap-2 flex-1">
                                            <div className="flex flex gap-1 items-center">
                                                <h3 className="text-lg font-semibold">Limit</h3>
                                                <HelpTip>
                                                    <p>Be aware that &quot;RESULTSET_SIZE&quot; caps the maximum number of rows returned by a query. (you can modify this configuration in the &quot;DB Configurations&quot; tab)</p>
                                                </HelpTip>
                                            </div>
                                            <p className="text-sm text-muted-foreground">
                                                Limits the number of rows returned by the query.
                                                <a
                                                    className="underline underline-offset-2 ml-2 text-primary hover:text-primary/80"
                                                    href="https://docs.falkordb.com/cypher/limit.html"
                                                    target="_blank"
                                                    rel="noreferrer"
                                                >
                                                    Learn more
                                                </a>
                                            </p>
                                        </div>
                                        <Input
                                            id="limitInput"
                                            className="text-center w-full sm:w-48"
                                            value={newLimit === 0 ? "∞" : newLimit}
                                            onChange={(e) => handleInfinityNumberChange(setNewLimit, e.target.value, 'limitInput')}
                                        />
                                    </div>
                                    <div className="flex-1 basis-0 flex flex-col items-center sm:flex-row sm:justify-between gap-2 p-2 bg-muted/10 rounded-lg">
                                        <div className="flex flex-col gap-2 flex-1">
                                            <h3 className="text-lg font-semibold">Node Expansion Limit</h3>
                                            <p className="text-sm text-muted-foreground">
                                                Limits the number of query rows loaded per expansion. Multiple relationships to the same neighbor may use multiple rows. Set to 0 for no application-level limit; database result limits may still apply.
                                            </p>
                                        </div>
                                        <Input
                                            id="expansionLimitInput"
                                            className="text-center w-full sm:w-48"
                                            value={newExpansionLimit === 0 ? "∞" : newExpansionLimit}
                                            onChange={(e) => handleInfinityNumberChange(setNewExpansionLimit, e.target.value, 'expansionLimitInput')}
                                        />
                                    </div>
                                </div>

                                {/* Default Query On-load */}
                                <div className="flex flex-col gap-2 p-2 bg-muted/10 rounded-lg">
                                    <div className="flex items-center gap-3">
                                        <Switch
                                            id="runDefaultQuerySwitch"
                                            className="data-[state=unchecked]:bg-border"
                                            checked={newRunDefaultQuery}
                                            onCheckedChange={() => createChangeHandler(setNewRunDefaultQuery)(!newRunDefaultQuery, 'runDefaultQuerySwitch')}
                                        />
                                        <div className="flex flex-col gap-1 flex-1">
                                            <h3 className="text-lg font-semibold">Default Query On-load</h3>
                                            <p className="text-sm text-muted-foreground">Define a query to run when the graph is loaded.</p>
                                        </div>
                                    </div>
                                    <div className="flex gap-2 items-center">
                                        <Input
                                            id="runDefaultQueryInput"
                                            className="flex-1 SofiaSans"
                                            placeholder="Enter default query..."
                                            value={newDefaultQuery}
                                            onChange={(e) => createChangeHandler(setNewDefaultQuery)(e.target.value, 'runDefaultQueryInput')}
                                            disabled={!newRunDefaultQuery}
                                        />
                                        {
                                            ((defaultQuery !== getDefaultQuery() && newRunDefaultQuery) || isResetting) &&
                                            <Button
                                                id="runDefaultQueryResetBtn"
                                                variant="Secondary"
                                                onClick={async () => {
                                                    setIsResetting(true);
                                                    try {
                                                        // add a delay to the reset to show the animation
                                                        await new Promise(resolve => { setTimeout(resolve, 1000); });
                                                        const q = getDefaultQuery();
                                                        setDefaultQuery(q);
                                                        setNewDefaultQuery(q);
                                                        localStorage.setItem("defaultQuery", q);
                                                        toast({
                                                            title: "Default query reset",
                                                            description: "Your default query has been reset.",
                                                        });
                                                    } finally {
                                                        setIsResetting(false);
                                                    }
                                                }}
                                                title="Reset"
                                            >
                                                <RotateCcw className={cn(isResetting && "animate-spin")} />
                                            </Button>
                                        }
                                    </div>
                                </div>
                                <button type="submit" className="hidden" aria-hidden="true" tabIndex={-1} />
                            </form>
                        </CardContent>
                    )}
                </Card>

                {/* User Experience Section */}
                <Card className="border-border shadow-sm">
                    <CardHeader
                        data-testid="userExperienceSectionHeader"
                        className="cursor-pointer hover:bg-muted/50 transition-colors p-2"
                        role="button"
                        tabIndex={0}
                        aria-expanded={expandedSections.userExperience}
                        onClick={() => toggleSection('userExperience')}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleSection('userExperience'); } }}
                    >
                        <div className="flex items-center justify-between">
                            <div className="space-y-1.5">
                                <CardTitle className="text-2xl font-semibold mobile:text-xl">User Experience</CardTitle>
                                <CardDescription className="text-sm">Customize browser behavior and visual preferences</CardDescription>
                            </div>
                            <ChevronRight className={cn("h-5 w-5 transition-transform duration-200", expandedSections.userExperience && "rotate-90")} />
                        </div>
                    </CardHeader>
                    {
                        expandedSections.userExperience &&
                        <CardContent>
                            <div className="flex gap-2 mobile:flex-col mobile:[&>div]:basis-auto mobile:[&>div]:grow-0">
                                <div className="flex-1 basis-0 flex flex-col gap-2">
                                    {/* Captions Keys */}
                                    <div className="flex-1 basis-0 flex flex-col gap-2 p-2 bg-muted/10 rounded-lg">
                                        <div className="flex flex-col gap-2">
                                            <h3 className="text-lg font-semibold">Captions Keys</h3>
                                            <p className="text-sm text-muted-foreground">Manage the caption: propertyKeys used for displaying captions on nodes.</p>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <Switch
                                                id="showPropertyKeyPrefixSwitch"
                                                aria-label="Add Property Key To Caption"
                                                className="data-[state=unchecked]:bg-border"
                                                checked={newShowPropertyKeyPrefix}
                                                onCheckedChange={() => createChangeHandler(setNewShowPropertyKeyPrefix)(!newShowPropertyKeyPrefix, 'showPropertyKeyPrefixSwitch')}
                                            />
                                            <div className="flex flex-col gap-2">
                                                <h3 className="text-lg font-semibold">Add Property Key To Caption</h3>
                                                <p className="text-sm text-muted-foreground">When enabled, show key before value in the caption. (company: FalkorDB)</p>
                                            </div>
                                        </div>
                                        {
                                            newCaptionsKeys.length > 0 ?
                                                <ul className="flex flex-col gap-1">
                                                    {newCaptionsKeys.map(([key, exactMatch], index) => (
                                                        // eslint-disable-next-line react/no-array-index-key
                                                        <li key={index} className="flex justify-between items-center p-1 bg-background rounded-lg">
                                                            <p>{key}</p>
                                                            <div className="flex gap-4 items-center">
                                                                <Tooltip>
                                                                    <TooltipTrigger asChild>
                                                                        <div tabIndex={-1}>
                                                                            <Switch
                                                                                aria-label={`Toggle exact match for ${key}`}
                                                                                className="data-[state=unchecked]:bg-border"
                                                                                checked={exactMatch}
                                                                                onCheckedChange={() => {
                                                                                    setNewCaptionsKeys(prev => prev.map(([k, v]) => k === key ? [k, !v] : [k, v]));
                                                                                }}
                                                                            />
                                                                        </div>
                                                                    </TooltipTrigger>
                                                                    <TooltipContent>
                                                                        <p>Toggle exact match for this caption key. (when enabled, the caption will only match the exact key)</p>
                                                                    </TooltipContent>
                                                                </Tooltip>

                                                                <Button
                                                                    className="p-1"
                                                                    variant="Delete"
                                                                    title="Remove Caption"
                                                                    onClick={() => {
                                                                        setNewCaptionsKeys(prev => prev.filter(([k]) => k !== key));
                                                                    }}
                                                                >
                                                                    <Trash2 size={16} />
                                                                </Button>
                                                            </div>
                                                        </li>
                                                    ))}
                                                </ul>
                                                : <p className="text-sm text-muted-foreground">No caption keys added. Add keys to display them on the nodes.</p>
                                        }
                                        <form className="flex gap-2 items-center mobile:flex-col mobile:items-stretch" onSubmit={handleAddCaptionKey}>
                                            <Input
                                                id="captionKeyInput"
                                                className="flex-1 h-fit"
                                                placeholder="Enter a caption key to display on nodes..."
                                                value={newCaption}
                                                onChange={(e) => setNewCaption(e.target.value)}
                                            />
                                            <Button
                                                id="addCaptionKeyBtn"
                                                disabled={!newCaption.trim()}
                                                variant="Primary"
                                                type="submit"
                                                label="Add Caption"
                                            >
                                                <PlusCircle />
                                            </Button>
                                        </form>
                                    </div>
                                </div>

                                <div className="flex-1 basis-0 flex flex-col gap-2">
                                    {/* Refresh Interval */}
                                    <div className="basis-0 grow flex flex-col sm:flex-row sm:justify-between sm:items-start gap-2 p-2 bg-muted/10 rounded-lg">
                                        <div className="flex flex-col gap-2 flex-1">
                                            {/* eslint-disable-next-line jsx-a11y/label-has-associated-control */}
                                            <label id="refreshIntervalLabel" htmlFor="refreshInterval" className="text-lg font-semibold">Refresh Interval</label>
                                            <p className="text-sm text-muted-foreground">
                                                Reload data every {newRefreshInterval} seconds (e.g graph info data, db memory usage, etc).
                                            </p>
                                        </div>
                                        <div className="sm:w-64">
                                            <div className="flex items-center gap-2">
                                                <button
                                                    type="button"
                                                    aria-label="Decrease refresh interval"
                                                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background hover:bg-muted"
                                                    onClick={() => nudgeSlider(newRefreshInterval, -1, 5, 60, setNewRefreshInterval, "refreshInterval")}
                                                >
                                                    <Minus className="h-4 w-4" />
                                                </button>
                                                <Slider
                                                    id="refreshInterval"
                                                    aria-labelledby="refreshIntervalLabel"
                                                    className="w-full"
                                                    min={5}
                                                    max={60}
                                                    value={[newRefreshInterval]}
                                                    onValueChange={(value) => createChangeHandler(setNewRefreshInterval)(value[value.length - 1], "refreshInterval")}
                                                />
                                                <button
                                                    type="button"
                                                    aria-label="Increase refresh interval"
                                                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background hover:bg-muted"
                                                    onClick={() => nudgeSlider(newRefreshInterval, 1, 5, 60, setNewRefreshInterval, "refreshInterval")}
                                                >
                                                    <Plus className="h-4 w-4" />
                                                </button>
                                            </div>
                                            <div className="flex justify-between text-xs text-muted-foreground mt-2">
                                                <span>5s</span>
                                                <span>60s</span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Max Tabs */}
                                    <div className="basis-0 grow flex flex-col sm:flex-row sm:justify-between sm:items-start gap-2 p-2 bg-muted/10 rounded-lg">
                                        <div className="flex flex-col gap-2 flex-1">
                                            <label id="maxTabsLabel" htmlFor="maxTabs" className="text-lg font-semibold">Max Tabs</label>
                                            <p className="text-sm text-muted-foreground">
                                                Keep up to {newMaxTabs} graph tabs open at once. Fewer tabs leaves more room for each label.
                                            </p>
                                        </div>
                                        <div className="sm:w-64">
                                            <div className="flex items-center gap-2">
                                                <button
                                                    type="button"
                                                    aria-label="Decrease max tabs"
                                                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background hover:bg-muted"
                                                    onClick={() => nudgeSlider(newMaxTabs, -1, MIN_GRAPH_TABS, MAX_GRAPH_TABS, setNewMaxTabs, "maxTabs")}
                                                >
                                                    <Minus className="h-4 w-4" />
                                                </button>
                                                <Slider
                                                    id="maxTabs"
                                                    aria-labelledby="maxTabsLabel"
                                                    className="w-full"
                                                    min={MIN_GRAPH_TABS}
                                                    max={MAX_GRAPH_TABS}
                                                    value={[newMaxTabs]}
                                                    onValueChange={(value) => createChangeHandler(setNewMaxTabs)(value[value.length - 1], "maxTabs")}
                                                />
                                                <button
                                                    type="button"
                                                    aria-label="Increase max tabs"
                                                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background hover:bg-muted"
                                                    onClick={() => nudgeSlider(newMaxTabs, 1, MIN_GRAPH_TABS, MAX_GRAPH_TABS, setNewMaxTabs, "maxTabs")}
                                                >
                                                    <Plus className="h-4 w-4" />
                                                </button>
                                            </div>
                                            <div className="flex justify-between text-xs text-muted-foreground mt-2">
                                                <span>{MIN_GRAPH_TABS}</span>
                                                <span>{MAX_GRAPH_TABS}</span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Graphs Sort Order */}
                                    <div className="basis-0 grow flex flex-col sm:flex-row sm:justify-between sm:items-start gap-2 p-2 bg-muted/10 rounded-lg">
                                        <div className="flex flex-col gap-2 flex-1">
                                            <label id="graphsSortOrderLabel" htmlFor="graphsSortOrder" className="text-lg font-semibold">Graphs Order</label>
                                            <p className="text-sm text-muted-foreground">
                                                Order the graph list and the Manage Graphs table by the time a graph was first seen, or by name.
                                            </p>
                                        </div>
                                        <div className="sm:w-64">
                                            <Select
                                                value={newGraphsSortOrder}
                                                onValueChange={(value) => createChangeHandler(setNewGraphsSortOrder)(value as GraphSortOrder, "graphsSortOrder")}
                                            >
                                                <SelectTrigger
                                                    id="graphsSortOrder"
                                                    data-testid="graphsSortOrder"
                                                    aria-labelledby="graphsSortOrderLabel"
                                                    className="w-full border border-border p-2"
                                                >
                                                    <SelectValue />
                                                </SelectTrigger>
                                                <SelectContent className="bg-background">
                                                    {
                                                        GRAPH_SORT_ORDERS.map((order) => (
                                                            <SelectItem
                                                                key={order}
                                                                value={order}
                                                                data-testid={`graphsSortOrder${order}`}
                                                            >
                                                                {GRAPH_SORT_ORDER_LABELS[order]}
                                                            </SelectItem>
                                                        ))
                                                    }
                                                </SelectContent>
                                            </Select>
                                        </div>
                                    </div>

                                    {/* Query Result Table View Preferences */}
                                    <div className="flex-1 basis-0 flex flex-col gap-2 p-2 bg-muted/10 rounded-lg">
                                        <h3 className="font-semibold">Query Result Table View Preferences</h3>
                                        <p>Customize the appearance of the table view.</p>
                                        <form className="flex flex-col gap-2 p-2" onSubmit={saveSettings}>
                                            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-2">
                                                <div className="flex flex-col gap-2 flex-1">
                                                    {/* eslint-disable-next-line jsx-a11y/label-has-associated-control */}
                                                    <label id="columnWidthLabel" htmlFor="columnWidth" className="font-semibold">Column Width</label>
                                                    <p className="text-sm text-muted-foreground">
                                                        Set the width of the table columns.
                                                    </p>
                                                </div>
                                                <div className="w-full sm:w-64">
                                                    <div className="flex items-center gap-2">
                                                        <button
                                                            type="button"
                                                            aria-label="Decrease column width"
                                                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background hover:bg-muted"
                                                            onClick={() => nudgeSlider(newColumnWidth, -5, 20, 80, setNewColumnWidth, "columnWidth")}
                                                        >
                                                            <Minus className="h-4 w-4" />
                                                        </button>
                                                        <Slider
                                                            id="columnWidth"
                                                            aria-labelledby="columnWidthLabel"
                                                            className="w-full"
                                                            type="%"
                                                            min={20}
                                                            max={80}
                                                            step={5}
                                                            value={[newColumnWidth]}
                                                            onValueChange={(value) => createChangeHandler(setNewColumnWidth)(value[value.length - 1], "columnWidth")}
                                                        />
                                                        <button
                                                            type="button"
                                                            aria-label="Increase column width"
                                                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background hover:bg-muted"
                                                            onClick={() => nudgeSlider(newColumnWidth, 5, 20, 80, setNewColumnWidth, "columnWidth")}
                                                        >
                                                            <Plus className="h-4 w-4" />
                                                        </button>
                                                    </div>
                                                    <div className="flex justify-between text-xs text-muted-foreground mt-2">
                                                        <span>20%</span>
                                                        <span>80%</span>
                                                    </div>
                                                </div>
                                            </div>
                                            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-2">
                                                <div className="flex flex-col gap-2 flex-1">
                                                    {/* eslint-disable-next-line jsx-a11y/label-has-associated-control */}
                                                    <label id="rowHeightLabel" htmlFor="rowHeight" className="font-semibold">Row Height</label>
                                                    <p className="text-sm text-muted-foreground">
                                                        Set the height of the table rows.
                                                    </p>
                                                </div>
                                                <div className="w-full sm:w-64">
                                                    <div className="flex items-center gap-2">
                                                        <button
                                                            type="button"
                                                            aria-label="Decrease row height"
                                                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background hover:bg-muted"
                                                            onClick={() => nudgeSlider(newRowHeight, -1, 40, 80, setNewRowHeight, "rowHeight")}
                                                        >
                                                            <Minus className="h-4 w-4" />
                                                        </button>
                                                        <Slider
                                                            id="rowHeight"
                                                            aria-labelledby="rowHeightLabel"
                                                            className="w-full"
                                                            type="px"
                                                            min={40}
                                                            max={80}
                                                            value={[newRowHeight]}
                                                            onValueChange={(value) => createChangeHandler(setNewRowHeight)(value[value.length - 1], "rowHeight")}
                                                        />
                                                        <button
                                                            type="button"
                                                            aria-label="Increase row height"
                                                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background hover:bg-muted"
                                                            onClick={() => nudgeSlider(newRowHeight, 1, 40, 80, setNewRowHeight, "rowHeight")}
                                                        >
                                                            <Plus className="h-4 w-4" />
                                                        </button>
                                                    </div>
                                                    <div className="flex justify-between text-xs text-muted-foreground mt-2">
                                                        <span>40px</span>
                                                        <span>80px</span>
                                                    </div>
                                                </div>
                                            </div>
                                            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-2">
                                                <div className="flex flex-col gap-2 flex-1">
                                                    {/* eslint-disable-next-line jsx-a11y/label-has-associated-control */}
                                                    <label id="rowHeightExpandMultipleLabel" htmlFor="rowHeightExpandMultiple" className="font-semibold">Row Height Expand Multiplier</label>
                                                    <p className="text-sm text-muted-foreground">
                                                        Height multiplier for expanded rows.
                                                    </p>
                                                </div>
                                                <div className="w-full sm:w-64">
                                                    <div className="flex items-center gap-2">
                                                        <button
                                                            type="button"
                                                            aria-label="Decrease row height expand multiplier"
                                                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background hover:bg-muted"
                                                            onClick={() => nudgeSlider(newRowHeightExpandMultiple, -1, 2, 8, setNewRowHeightExpandMultiple, "rowHeightExpandMultiple")}
                                                        >
                                                            <Minus className="h-4 w-4" />
                                                        </button>
                                                        <Slider
                                                            id="rowHeightExpandMultiple"
                                                            aria-labelledby="rowHeightExpandMultipleLabel"
                                                            className="w-full"
                                                            type="multiplier"
                                                            min={2}
                                                            max={8}
                                                            step={1}
                                                            value={[newRowHeightExpandMultiple]}
                                                            onValueChange={(value) => createChangeHandler(setNewRowHeightExpandMultiple)(value[value.length - 1], "rowHeightExpandMultiple")}
                                                        />
                                                        <button
                                                            type="button"
                                                            aria-label="Increase row height expand multiplier"
                                                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background hover:bg-muted"
                                                            onClick={() => nudgeSlider(newRowHeightExpandMultiple, 1, 2, 8, setNewRowHeightExpandMultiple, "rowHeightExpandMultiple")}
                                                        >
                                                            <Plus className="h-4 w-4" />
                                                        </button>
                                                    </div>
                                                    <div className="flex justify-between text-xs text-muted-foreground mt-2">
                                                        <span>2X</span>
                                                        <span>8X</span>
                                                    </div>
                                                </div>
                                            </div>
                                        </form>
                                    </div>
                                </div>
                            </div>
                        </CardContent>
                    }
                </Card>

                {/* Sticky Save/Cancel Buttons */}
                {
                    hasChanges &&
                    <div className="bg-background flex gap-4 px-4 py-4 sticky -bottom-8 justify-center shadow-t-2xl rounded-t-lg">
                        <Button
                            data-testid="cancelSettingsButton"
                            id="cancelQuerySettingsBtn"
                            variant="Secondary"
                            onClick={handleDiscardSettings}
                        >
                            <p>Cancel Changes</p>
                        </Button>
                        <Button
                            data-testid="saveSettingsButton"
                            id="saveQuerySettingsBtn"
                            variant="Primary"
                            type="button"
                            onClick={() => handleSubmit()}
                        >
                            <p>Save Settings</p>
                        </Button>
                    </div>
                }
            </div>
            <Dialog
                open={deleteKeyDialogOpen}
                onOpenChange={(open) => {
                    setDeleteKeyDialogOpen(open);
                    if (!open && !isDeletingKey) {
                        setPendingDeleteKeyId(null);
                    }
                }}
            >
                <DialogContent className="sm:max-w-md rounded-lg" data-testid="deleteChatApiKeyDialog">
                    <DialogHeader>
                        <DialogTitle>Delete API key</DialogTitle>
                        <DialogDescription>
                            {`Are you sure you want to delete ${pendingDeleteKey?.label ?? "this API key"}? This action cannot be undone.`}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            type="button"
                            variant="Secondary"
                            onClick={() => {
                                setDeleteKeyDialogOpen(false);
                                setPendingDeleteKeyId(null);
                            }}
                            disabled={isDeletingKey}
                        >
                            Cancel
                        </Button>
                        <Button
                            type="button"
                            variant="Delete"
                            data-testid="confirmDeleteChatApiKeyButton"
                            onClick={confirmDeleteKey}
                            disabled={isDeletingKey || !pendingDeleteKeyId}
                        >
                            {isDeletingKey ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                            <span>{isDeletingKey ? "Deleting..." : "Delete"}</span>
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div >
    );
}
