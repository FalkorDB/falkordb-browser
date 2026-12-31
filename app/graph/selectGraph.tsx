/* eslint-disable @typescript-eslint/no-use-before-define */

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fetchOptions, getActiveConnectionIdGlobal, getConnectionEpoch, getGraphListGeneration, getMemoryUsage, getSSEGraphResult, prepareArg, Row, securedFetch } from "@/lib/utils";
import { useSession } from "next-auth/react";
import { useToast } from "@/components/ui/use-toast";
import { ChevronDown, ChevronUp, Loader2, Settings, X } from "lucide-react";
import Button from "../components/ui/Button";
import { IndicatorContext, BrowserSettingsContext, ConnectionContext, GraphContext, GraphTabsContext } from "../components/provider";
import PaginationList from "../components/PaginationList";
import TableComponent from "../components/TableComponent";
import ExportGraph from "../components/ExportGraph";
import DeleteGraph from "../components/graph/DeleteGraph";
import DuplicateGraph from "../components/graph/DuplicateGraph";
import UploadGraph from "../components/graph/UploadGraph";
import GraphLoadIndicator, { GraphLoadDot } from "../components/graph/GraphLoadIndicator";
import { Graph } from "../api/graph/model";
import keepSelectedGraphs from "./graphSelection";
import ResizableBox from "@/components/ui/ResizableBox";
import { useResizableSize } from "@/lib/useResizableSize";
import useIsMobile from "@/lib/useIsMobile";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { observeGraphsFirstSeen, readGraphsFirstSeen, recordGraphsFirstSeen, renameGraphFirstSeen, sortGraphNames, type GraphsFirstSeen } from "@/lib/graphSortOrder";

interface Props {
    options: string[] | undefined,
    setOptions: (options: string[] | undefined) => void
    selectedValue: string
    setSelectedValue: (value: string) => void
    setGraph: (graph: Graph) => void
}

/**
 * Renders a selectable and manageable list of Graph entities with creation, export, duplicate and delete controls.
 *
 * Renders a dropdown for selecting an existing graph and a management dialog that lists entries with memory, node, and edge metrics (admin users see editable names). Handles loading of options and per-row metric loaders, selection state, and CRUD interactions.
 *
 * @param props.options - Array of graph names shown in the list.
 * @param props.setOptions - Callback to replace the options array.
 * @param props.selectedValue - Currently selected graph name.
 * @param props.setSelectedValue - Callback to update the selected graph name.
 * @param props.setGraph - Callback to set the active Graph model instance when selection changes.
 * @returns The component's rendered JSX element.
 */
export default function SelectGraph({ options, setOptions, selectedValue, setSelectedValue, setGraph }: Props) {
    const { indicator, setIndicator } = useContext(IndicatorContext);
    const { markGraphNamesKnown } = useContext(GraphContext);
    const { recoveryReady } = useContext(GraphTabsContext);
    const isMobile = useIsMobile();
    const { isReadOnly, supportsOffload, offloadedGraphs, refreshOffloadedGraphs, pruneOffloadedGraphs, renameOffloadedGraph, supersedeGraphRefreshes, activeConnectionId, prefixConnectionId, graphReadGate, captureGraphSessionOwner } = useContext(ConnectionContext);
    const {
        settings: {
            graphInfo: { showMemoryUsage },
            userExperienceSettings: { refreshInterval, graphsSortOrder }
        },
        tutorialOpen
    } = useContext(BrowserSettingsContext);

    // GRAPH.LIST omits offloaded graphs, so merge the stubs back in — otherwise
    // an offloaded graph disappears from the UI instead of showing as offloaded.
    const safeOptions = useMemo(() => {
        if (!recoveryReady) return [];
        const opts = options ?? [];
        const missing = tutorialOpen ? [] : offloadedGraphs.filter((name) => !opts.includes(name));

        return missing.length ? [...opts, ...missing].sort((a, b) => a.localeCompare(b)) : opts;
    }, [options, offloadedGraphs, tutorialOpen, recoveryReady]);
    const canRefreshRef = useRef(false);
    canRefreshRef.current = recoveryReady && !tutorialOpen;

    const inputRef = useRef<HTMLInputElement>(null);
    // Monotonic sequence so two overlapping graph-list refreshes on the SAME
    // connection can't apply out of order (the newest refresh wins).
    const optionsSeqRef = useRef(0);
    // Mirror of the current list, so a periodic refresh that returns the same
    // names doesn't hand down a new array and rebuild every table row.
    const optionsRef = useRef(options);

    useEffect(() => { optionsRef.current = options; }, [options]);

    const { toast } = useToast();
    const { data: session, status } = useSession();
    const sessionRole = session?.user.role;

    const [open, setOpen] = useState(false);
    const [rows, setRows] = useState<Row[]>([]);
    const [openMenage, setOpenMenage] = useState(false);
    const [openDuplicate, setOpenDuplicate] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [graphsFirstSeen, setGraphsFirstSeen] = useState<GraphsFirstSeen>({});

    // The first-seen history is connection-scoped localStorage, but its prefix
    // follows the session, which lags `activeConnectionId` through a switch. In
    // that window the list already describes the new server while storage still
    // points at the old one, and recording rebuilds the map — so it would stamp
    // one server's graphs into the other's history and drop what was there.
    // `null` is first load, where the list is fetched off the session too.
    // The module-level id is checked as well because a switch sets it before
    // React's: between the two, every request is already pinned to the new
    // server while both values here still name the old one.
    const canRecordHistory = useCallback(
        () => (activeConnectionId === null || prefixConnectionId === activeConnectionId)
            && getActiveConnectionIdGlobal() === activeConnectionId,
        [activeConnectionId, prefixConnectionId]
    );

    // Storage moved to another connection, so the timestamps in hand belong to
    // the one just left — re-read, or the new server's list is ordered by the
    // old server's history until something records over it.
    useEffect(() => {
        setGraphsFirstSeen(readGraphsFirstSeen());
    }, [prefixConnectionId]);

    const { size: manageSize, onResize: onManageResize } = useResizableSize("manageGraphs-size", 750, 493, 400, 300);

    // A refresh can auto-select the only remaining graph while the list is open
    // (opening it refreshes); that selection was not the user's, so it must not
    // close the list they just opened.
    const autoSelectedRef = useRef<string | null>(null);

    useEffect(() => {
        const autoSelected = autoSelectedRef.current === selectedValue;
        autoSelectedRef.current = null;
        if (!autoSelected) setOpen(false);
    }, [selectedValue]);

    // GRAPH.LIST carries no creation time, so the chronological orders go by
    // when this browser first saw each graph. The tutorial's demo graphs are
    // not the user's, so they are kept out of that history.
    // What is rendered is only ever an observation, so it records new graphs
    // but forgets none: a graph can be missing from it because a refresh has
    // not landed, because a connection switch left the old list in place, or
    // because it is offloaded and the probe that says so has not answered yet.
    // Forgetting it there would hand it back as brand new the moment it
    // reappears. Deletions are confirmed and go through `handleSetGraphNames`.
    useEffect(() => {
        if (tutorialOpen || !canRecordHistory() || options === undefined || safeOptions.length === 0) return;

        setGraphsFirstSeen(observeGraphsFirstSeen(safeOptions));
    }, [safeOptions, options, tutorialOpen, canRecordHistory]);

    // A list handed back by an explicit action IS confirmed, so it records even
    // when it is empty — deleting the last graph must still forget its name, or
    // recreating it later would reuse the old timestamp. The stubs are pruned to
    // match, or a deleted offloaded graph would be merged straight back in (and
    // its timestamp with it) until the next probe. Superseding first discards
    // every refresh already in flight — this component's and the provider's
    // alike — so a list read before the mutation cannot land after it and put
    // the old names back, to be recorded as an observation.
    const handleSetGraphNames = useCallback((names: string[]) => {
        supersedeGraphRefreshes();
        setOptions(names);
        pruneOffloadedGraphs(names);
        if (!tutorialOpen && canRecordHistory()) setGraphsFirstSeen(recordGraphsFirstSeen(names));
    }, [setOptions, pruneOffloadedGraphs, supersedeGraphRefreshes, tutorialOpen, canRecordHistory]);

    const sortedOptions = useMemo(
        () => sortGraphNames(safeOptions, graphsSortOrder, graphsFirstSeen),
        [safeOptions, graphsSortOrder, graphsFirstSeen]
    );


    const getOptions = useCallback(async () => {
        if (!canRefreshRef.current) return;
        const graphRead = graphReadGate.capture();
        if (graphRead === null) return;
        // Pin the refresh to the connection active when it started and discard a
        // stale result if the connection changed mid-flight (epoch), a mutation
        // published a confirmed list (generation) or a newer refresh on the same
        // connection started (optionsSeq) — the newest wins.
        const seq = (optionsSeqRef.current += 1);
        const startEpoch = getConnectionEpoch();
        const generation = getGraphListGeneration();
        const cid = getActiveConnectionIdGlobal();
        const isSessionOwnerCurrent = captureGraphSessionOwner();
        const isCurrent = () => canRefreshRef.current && getConnectionEpoch() === startEpoch
            && isSessionOwnerCurrent()
            && graphReadGate.isCurrent(graphRead)
            && getGraphListGeneration() === generation
            && optionsSeqRef.current === seq;
        const gToast = ((...a: Parameters<typeof toast>) => { if (isCurrent()) toast(...a); }) as typeof toast;
        const gInd = (i: "online" | "offline") => { if (isCurrent()) setIndicator(i); };
        const res = await fetchOptions(
            gToast, gInd, indicator, cid,
            () => isSessionOwnerCurrent() && getConnectionEpoch() === startEpoch && graphReadGate.isCurrent(graphRead),
        );
        if (!isCurrent() || !res) return;
        // Offloaded graphs can change between refreshes, so keep the enterprise
        // load indicators in sync with the list. The stubs are refreshed BEFORE
        // the list is published: a graph offloaded since the last refresh drops
        // out of GRAPH.LIST, so publishing first would take it out of the merged
        // list until the stubs land — long enough for the first-seen history to
        // forget it and stamp it as brand new when it comes back. Pinning the
        // probe to `cid` keeps both halves describing the same connection.
        await refreshOffloadedGraphs(cid);
        if (!isCurrent()) return;
        const prev = optionsRef.current;
        const unchanged = prev !== undefined && prev.length === res.opts.length && prev.every((name, i) => name === res.opts[i]);
        if (!unchanged) setOptions(res.opts);
        // Even an unchanged list confirms the graphs after a failed first list.
        markGraphNamesKnown();
        if (res.autoSelect) {
            autoSelectedRef.current = res.autoSelect;
            setSelectedValue(res.autoSelect);
        }
    }, [toast, setIndicator, indicator, setSelectedValue, setOptions, refreshOffloadedGraphs, markGraphNamesKnown, graphReadGate, captureGraphSessionOwner]);

    const loadMemory = useCallback((opt: string) =>
        async () => {
            try {
                const startEpoch = getConnectionEpoch();
                const cid = getActiveConnectionIdGlobal();
                const memoryMap = await getMemoryUsage(opt, toast, setIndicator, cid);
                if (getConnectionEpoch() !== startEpoch) return "N/A";
                const memoryValue = memoryMap.get("total_graph_sz_mb") || '<1';

                return `${memoryValue} MB`;
            } catch {
                return "N/A";
            }
        }, [toast, setIndicator]);

    const loadNodesCount = useCallback((opt: string) =>
        async () => {
            try {
                const startEpoch = getConnectionEpoch();
                const cid = getActiveConnectionIdGlobal();
                const result = await getSSEGraphResult(`api/graph/${prepareArg(opt)}/count/nodes`, toast, setIndicator, { connectionId: cid, missingGraphExpected: true }) as { nodes?: number };
                if (getConnectionEpoch() !== startEpoch) return "N/A";

                if (result.nodes == null || !Number.isFinite(Number(result.nodes))) return "N/A";

                return Number(result.nodes).toLocaleString();
            } catch {
                return "N/A";
            }
        }, [toast, setIndicator]);

    const loadEdgesCount = useCallback((opt: string) =>
        async () => {
            try {
                const startEpoch = getConnectionEpoch();
                const cid = getActiveConnectionIdGlobal();
                const result = await getSSEGraphResult(`api/graph/${prepareArg(opt)}/count/edges`, toast, setIndicator, { connectionId: cid, missingGraphExpected: true }) as { edges?: number };
                if (getConnectionEpoch() !== startEpoch) return "N/A";

                if (result.edges == null || !Number.isFinite(Number(result.edges))) return "N/A";

                return Number(result.edges).toLocaleString();
            } catch {
                return "N/A";
            }
        }, [toast, setIndicator]);

    // Metrics are read per graph, and reading an offloaded graph loads it back
    // into memory — so report them as N/A instead of undoing the offload.
    const buildMetricCells = useCallback((opt: string): Row["cells"] => {
        const offloaded = offloadedGraphs.includes(opt);
        const cells: Row["cells"] = [];

        if (showMemoryUsage) {
            cells.push(offloaded ? { value: "N/A", type: "readonly" } : { loadCell: loadMemory(opt), type: "readonly" });
        }

        cells.push(
            offloaded ? { value: "N/A", type: "readonly" } : { loadCell: loadNodesCount(opt), type: "readonly" },
            offloaded ? { value: "N/A", type: "readonly" } : { loadCell: loadEdgesCount(opt), type: "readonly" }
        );

        return cells;
    }, [offloadedGraphs, showMemoryUsage, loadMemory, loadNodesCount, loadEdgesCount]);

    const handleSetOption = useCallback(async (input: string, optionName: string) => {
        if (input === optionName) return true;
        const option = input.trim();
        if (!option) {
            toast({ title: "Error", description: "Graph name cannot be empty", variant: "destructive" });
            return false;
        }
        if (option === optionName) return true;
        const startEpoch = getConnectionEpoch();
        const cid = getActiveConnectionIdGlobal();
        const result = await securedFetch(
            `api/graph/${prepareArg(option)}`,
            {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ sourceName: optionName })
            },
            toast,
            setIndicator,
            cid
        );

        if (getConnectionEpoch() !== startEpoch) return false;

        if (result.ok) {
            supersedeGraphRefreshes();

            // A rename is the same graph under a new name, so it keeps the time
            // it was first seen instead of sorting as a brand-new graph. The
            // rendered map is updated with it, or the row jumps to the far end
            // of the order for the render between here and the recording effect.
            if (canRecordHistory()) setGraphsFirstSeen(renameGraphFirstSeen(optionName, option));

            // The stub is keyed by name, so it has to follow the rename too, or
            // the old name is merged back in beside the new one below.
            renameOffloadedGraph(optionName, option);

            const newOptions = safeOptions.map((opt) => (opt === optionName ? option : opt));
            setOptions!(newOptions);

            if (setSelectedValue && optionName === selectedValue) setSelectedValue(option);

            // Rebuild rows to reflect the updated option names
            setRows(newOptions.map((opt) => {
                const baseCell = sessionRole === "Admin"
                    ? { value: opt, onChange: (value: string) => handleSetOption(value, opt), type: "text" as const }
                    : { value: opt, type: "readonly" as const };

                return {
                    checked: false,
                    name: opt,
                    cells: [baseCell, ...buildMetricCells(opt)]
                };
            }));
        }

        return result.ok;
    }, [toast, setIndicator, safeOptions, setOptions, setSelectedValue, selectedValue, sessionRole, buildMetricCells, canRecordHistory, renameOffloadedGraph, supersedeGraphRefreshes]);

    // For after a delete or a duplicate, so that the next action starts from a new selection.
    const clearSelection = () => setRows(prev => prev.map(row => ({ ...row, checked: false })));

    const handleSetRows = useCallback((opts: string[]) => {
        setRows((prev) => {
            const selected = keepSelectedGraphs(prev, opts);

            return opts.map((opt) => {
                const baseCell = sessionRole === "Admin"
                    ? { value: opt, onChange: (value: string) => handleSetOption(value, opt), type: "text" as const }
                    : { value: opt, type: "readonly" as const };

                return {
                    checked: selected.has(opt),
                    name: opt,
                    cells: [baseCell, ...buildMetricCells(opt)]
                };
            });
        });
    }, [sessionRole, handleSetOption, buildMetricCells]);

    useEffect(() => {
        if (!openMenage) {
            if (openDuplicate) setOpenDuplicate(false);
        }
    }, [openMenage, openDuplicate]);

    useEffect(() => {
        handleSetRows(sortedOptions);
    }, [sortedOptions, handleSetRows]);

    // Graphs can be created, dropped or offloaded outside this tab, so refresh
    // the list (and with it the offloaded stubs) on the same interval the rest
    // of the app polls with, on top of the refresh done when the list is opened.
    useEffect(() => {
        if (status !== "authenticated" || indicator === "offline" || !recoveryReady || tutorialOpen) return undefined;

        const seconds = Number.isFinite(refreshInterval) && refreshInterval > 0 ? refreshInterval : 30;
        const interval = setInterval(() => { getOptions(); }, seconds * 1000);

        return () => clearInterval(interval);
    }, [status, indicator, refreshInterval, getOptions, recoveryReady, tutorialOpen]);

    const handleOpenChange = async (o: boolean) => {
        setOpen(o && recoveryReady);

        if (!o || !recoveryReady || tutorialOpen) return;

        try {
            setIsLoading(true);
            await getOptions();
        } finally {
            setIsLoading(false);
        }
    };

    const handleClick = (value: string) => {
        if (!recoveryReady) return;
        setSelectedValue(value);
        setOpen(false);
    };

    // Enterprise-only: GRAPH.STUBS reports the graphs offloaded from memory.
    const renderLoadIndicator = useCallback((name: string) => {
        if (!supportsOffload) return null;

        return <GraphLoadIndicator offloaded={offloadedGraphs.includes(name)} dataTestId={`graphLoadIndicator${name}`} />;
    }, [supportsOffload, offloadedGraphs]);

    const [mounted, setMounted] = useState(false);

    useEffect(() => { setMounted(true); }, []);

    useEffect(() => {
        if (!openMenage) return undefined;
        const handler = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            if (inputRef.current === document.activeElement) return;
            setOpenMenage(false);
        };
        window.addEventListener("keydown", handler);
        return () => window.removeEventListener("keydown", handler);
    }, [openMenage]);

    return (
        <>
            <Popover open={open} onOpenChange={handleOpenChange}>
                <PopoverTrigger disabled={safeOptions.length === 0 || indicator === "offline"} asChild>
                    <Button
                        className="min-w-0 basis-0 grow bg-background rounded-lg border border-border p-2 justify-left disabled:text-gray-400 disabled:opacity-100 p-1 text-sm"
                        label={selectedValue || "Select Graph"}
                        title={!recoveryReady ? "Restoring graphs" : safeOptions.length === 0 ? "There are no Graphs" : undefined}
                        indicator={indicator}
                        data-testid="selectGraph"
                    >
                        {
                            open ?
                                <ChevronUp className="min-w-4 min-h-4" />
                                :
                                <ChevronDown className="min-w-4 min-h-4" />
                        }
                    </Button>
                </PopoverTrigger>
                <PopoverContent
                    // Radix copies this computed z-index onto its popper wrapper, and the
                    // wrapper's transform makes that the only value that counts. On mobile
                    // it has to clear the graph info bottom sheet, which sits at z-40.
                    className="z-20 mobile:z-50 h-[40dvh] min-h-fit w-[350px] mobile:w-[85vw] mt-2 overflow-hidden border border-border rounded-lg flex flex-col items-center p-2"
                    onInteractOutside={(e) => { if (openMenage || tutorialOpen) e.preventDefault(); }}
                    onEscapeKeyDown={(e) => { if (openMenage || tutorialOpen) e.preventDefault(); }}
                >
                    <PaginationList
                        className="basis-0 grow min-h-fit p-0"
                        list={sortedOptions}
                        onClick={handleClick}
                        dataTestId="selectGraph"
                        label="Graph"
                        afterSearchCallback={() => { }}
                        isSelected={(value) => selectedValue === value}
                        isLoading={isLoading}
                        searchRef={inputRef}
                        itemIndicator={(item) => renderLoadIndicator(item)}
                    />
                    <div className="flex gap-2">
                        <Button
                            className="w-fit px-2 py-1 text-xs"
                            variant="Primary"
                            label="Manage"
                            data-testid="manageGraphs"
                            onClick={() => { setOpenMenage(true); if (isMobile) setOpen(false); }}
                        >
                            <Settings size={16} />
                        </Button>
                    </div>
                </PopoverContent>
            </Popover>
            {
                mounted && openMenage && createPortal(
                    <>
                        {isMobile && (
                            <button
                                type="button"
                                aria-label="Close Manage Graphs"
                                className="fixed inset-0 z-40 bg-black/50"
                                onClick={() => setOpenMenage(false)}
                            />
                        )}
                        <ResizableBox
                            width={manageSize.width}
                            height={manageSize.height}
                            minWidth={400}
                            minHeight={300}
                            direction="bottom-right"
                            onResizeEnd={(w, h) => onManageResize(w, h)}
                            // The stored 750px window overflows a phone and dragging a handle is
                            // meaningless on touch, so pin the panel to the viewport instead.
                            // `style` is spread after width/height inside ResizableBox, so it wins.
                            style={isMobile ? { width: "calc(100vw - 16px)", height: "calc(100dvh - 16px)" } : undefined}
                            className={`fixed flex flex-col gap-2 border border-border rounded-lg shadow-lg p-2 bg-background ${isMobile ? "top-2 left-2 z-50" : "top-16 left-3 z-30"}`}
                            data-testid="manageContent"
                        >
                        <div
                            role="dialog"
                            aria-label="Manage Graphs"
                            className="h-full w-full flex flex-col gap-2"
                        >
                            <div className="flex flex-row justify-between items-center border-b border-border pb-1">
                                <div className="flex items-center gap-2 text-2xl">
                                    <h2 className="font-medium">Manage Graphs</h2>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <button type="button" className="cursor-default bg-transparent">[{isLoading || !recoveryReady ? <Loader2 className="inline animate-spin" /> : safeOptions.length}]</button>
                                        </TooltipTrigger>
                                        <TooltipContent className="max-w-[300px]">
                                            <p>{recoveryReady ? `Graphs Count: ${safeOptions.length}` : "Restoring graphs"}</p>
                                            <ul className="mt-1 max-h-[200px] overflow-auto flex flex-col gap-1">
                                                {
                                                    sortedOptions.map((name) => (
                                                        <li key={name} className="flex items-center gap-2">
                                                            {supportsOffload && <GraphLoadDot offloaded={offloadedGraphs.includes(name)} />}
                                                            <span className="truncate">{name}</span>
                                                        </li>
                                                    ))
                                                }
                                            </ul>
                                        </TooltipContent>
                                    </Tooltip>
                                </div>
                                <div className="flex gap-2 items-center">
                                    <Settings size={22} className="text-foreground/60" />
                                    <Button
                                        aria-label="Close"
                                        data-testid="closeManage"
                                        onClick={() => setOpenMenage(false)}
                                    >
                                        <X />
                                    </Button>
                                </div>
                            </div>
                            <TableComponent
                                className="grow overflow-hidden gap-2"
                                label="Graphs"
                                entityName="Graph"
                                headers={[
                                    "Name",
                                    ...(showMemoryUsage ? [{ name: "Memory Usage", width: "20%" }] : []),
                                    { name: "Nodes #", width: "10%" },
                                    { name: "Edges #", width: "10%" }
                                ]}
                                rows={rows}
                                setRows={setRows}
                                inputRef={inputRef}
                                itemHeight={24}
                                // Undefined (not a null-returning callback) so the
                                // "Status" column disappears entirely without offload.
                                rowIndicator={supportsOffload ? renderLoadIndicator : undefined}
                            >
                                {
                                    !isReadOnly &&
                                    <>
                                        <DeleteGraph
                                            rows={rows.filter(opt => opt.checked)}
                                            selectedValue={selectedValue}
                                            setGraphName={setSelectedValue}
                                            setGraph={setGraph}
                                            setOpenMenage={setOpenMenage}
                                            graphNames={safeOptions}
                                            setGraphNames={(names) => {
                                                clearSelection();
                                                handleSetGraphNames(names);
                                            }}
                                        />
                                        <ExportGraph
                                            selectedValues={rows.filter(opt => opt.checked).map(opt => opt.cells[0].value as string)}

                                        />
                                        {(() => {
                                            const selectedGraphNames = rows.filter(opt => opt.checked).map(opt => opt.cells[0].value as string);
                                            return (
                                                <UploadGraph
                                                    graphName={selectedGraphNames.length === 1 ? selectedGraphNames[0] : ""}
                                                    disabled={selectedGraphNames.length !== 1}
                                                    onSuccess={() => {
                                                        setOpenMenage(false);
                                                        setOpen(false);
                                                    }}
                                                />
                                            );
                                        })()}
                                        <DuplicateGraph
                                            selectedValue={rows.filter(opt => opt.checked).map(opt => opt.cells[0].value as string)[0]}

                                            open={openDuplicate}
                                            onOpenChange={setOpenDuplicate}
                                            onDuplicate={(duplicateName) => {
                                                supersedeGraphRefreshes();
                                                clearSelection();
                                                setSelectedValue(duplicateName);
                                                setOptions!([...safeOptions, duplicateName]);
                                            }}
                                            disabled={rows.filter(opt => opt.checked).length !== 1}
                                        />
                                    </>
                                }
                            </TableComponent>
                        </div>
                    </ResizableBox >
                    </>,
                    document.body
                )
            }
        </>
    );
}