'use client';

/* eslint-disable react/require-default-props */

import { ChevronDown, Circle, Pause, Pin, PinOff, Play, Shrink, Telescope, ZoomIn, ZoomOut } from "lucide-react";
import { Dispatch, SetStateAction, useContext, useEffect, useRef } from "react";
import type { CanvasDimension, HierarchyDirection, LayoutMode, RadialDirection } from "@falkordb/canvas";
import { cn, GraphRef, Node, Link } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import Button from "../components/ui/Button";
import { ForceGraphContext, IndicatorContext, BrowserSettingsContext } from "../components/provider";
import { Graph } from "../api/graph/model";

const LAYOUTS: { value: LayoutMode; label: string }[] = [
    { value: 'force', label: 'Force' },
    { value: 'tree', label: 'Tree' },
    { value: 'radial', label: 'Radial' },
];

const DIMENSIONS: { value: CanvasDimension; label: string; title: string }[] = [
    { value: '2d', label: '2D', title: 'Show the graph in 2D' },
    { value: '3d', label: '3D', title: 'Show the graph in 3D' },
];

// The icons are 18px, so the tap area has to come from the control itself to
// clear the touch minimum. Desktop keeps the compact size.
const CONTROL_CLASS = "text-nowrap p-1 pointer-events-auto rounded-md hover:bg-secondary mobile:min-h-10 mobile:min-w-10 mobile:justify-center";

const HIERARCHY_DIRECTIONS: { value: HierarchyDirection; label: string }[] = [
    { value: 'td', label: 'Top → Down' },
    { value: 'bu', label: 'Bottom → Up' },
    { value: 'lr', label: 'Left → Right' },
    { value: 'rl', label: 'Right → Left' },
];

const RADIAL_DIRECTIONS: { value: RadialDirection; label: string }[] = [
    { value: 'out', label: 'Outward' },
    { value: 'in', label: 'Inward' },
];

function getDefaultDirection(mode: LayoutMode): string {
    if (mode === 'tree') return 'td';
    if (mode === 'radial') return 'out';
    return '';
}

function isDirectionValidForLayout(mode: LayoutMode, dir: string): boolean {
    if (mode === 'tree') return HIERARCHY_DIRECTIONS.some(d => d.value === dir);
    if (mode === 'radial') return RADIAL_DIRECTIONS.some(d => d.value === dir);
    return false;
}

interface Props {
    graph: Graph,
    disabled: boolean,
    canvasRef: GraphRef,
    dimmed: boolean,
    setDimmed: Dispatch<SetStateAction<boolean>>,
    selectedElements: (Node | Link)[],
    /** Off when the zoom group is rendered on its own, as it is on the mobile canvas. */
    showZoom?: boolean,
}

interface ZoomControlsProps {
    canvasRef: GraphRef,
    disabled: boolean,
    selectedElements: (Node | Link)[],
    className?: string,
}

export function ZoomControls({
    canvasRef,
    disabled,
    selectedElements,
    className,
}: ZoomControlsProps) {

    const { indicator } = useContext(IndicatorContext);

    const handleZoomClick = (changeFactor: number) => {
        const canvas = canvasRef.current;
        if (!canvas) return;

        // If elements are selected, pan to their centroid first, then zoom.
        if (selectedElements.length > 0) {
            const graphData = canvas.getGraphData();
            const selectedNodeIds = new Set<number>();
            for (const el of selectedElements) {
                if ('source' in el) {
                    selectedNodeIds.add(el.source as number);
                    selectedNodeIds.add(el.target as number);
                } else {
                    selectedNodeIds.add(el.id);
                }
            }
            const focusedNodes = graphData.nodes.filter(n => selectedNodeIds.has(n.id));
            if (focusedNodes.length > 0) {
                const cx = focusedNodes.reduce((s, n) => s + (n.x ?? 0), 0) / focusedNodes.length;
                const cy = focusedNodes.reduce((s, n) => s + (n.y ?? 0), 0) / focusedNodes.length;
                canvas.centerAt(cx, cy, 300);
            }
        }

        canvas.zoom(canvas.getZoom() * changeFactor);
    };

    return (
        <div data-testid="zoomControls" className={cn("flex items-center gap-1", className)}>
            <Button
                data-testid="zoomInControl"
                className={CONTROL_CLASS}
                disabled={disabled}
                indicator={indicator}
                title="Zoom in"
                onClick={() => handleZoomClick(1.1)}
            >
                <ZoomIn size={18} />
            </Button>
            <Button
                data-testid="centerControl"
                className={CONTROL_CLASS}
                disabled={disabled}
                indicator={indicator}
                title="Fit graph to screen"
                onClick={() => canvasRef.current?.zoomToFit()}
            >
                <Shrink size={18} />
            </Button>
            <Button
                data-testid="zoomOutControl"
                className={CONTROL_CLASS}
                disabled={disabled}
                indicator={indicator}
                title="Zoom out"
                onClick={() => handleZoomClick(0.9)}
            >
                <ZoomOut size={18} />
            </Button>
        </div>
    );
}

export default function Controls({
    graph,
    disabled,
    canvasRef,
    dimmed,
    setDimmed,
    selectedElements,
    showZoom = true,
}: Props) {

    const { indicator } = useContext(IndicatorContext);
    const {
        layout,
        setLayout: setContextLayout,
        direction: contextDirection,
        setDirection: setContextDirection,
        dimension,
        setDimension,
        animation,
        setAnimation,
        pinned,
        setPinned,
    } = useContext(ForceGraphContext);
    const { tutorialOpen } = useContext(BrowserSettingsContext);

    const directionsRef = useRef<Record<string, string>>({
        tree: layout === 'tree' ? (contextDirection || 'td') : 'td',
        radial: layout === 'radial' ? (contextDirection || 'out') : 'out',
    });

    // Keep the per-layout direction memory in sync with externally driven context
    // updates (e.g. URL restoration), without letting a direction from one layout
    // bleed into another.
    useEffect(() => {
        if (layout === 'force' || !contextDirection) return;
        if (isDirectionValidForLayout(layout, contextDirection)) {
            directionsRef.current = { ...directionsRef.current, [layout]: contextDirection };
        }
    }, [layout, contextDirection]);

    const direction = (() => {
        if (layout === 'force') return '';
        if (isDirectionValidForLayout(layout, contextDirection)) return contextDirection;
        return directionsRef.current[layout] || getDefaultDirection(layout);
    })();

    // The canvas follows these through ForceGraphContext, so the handlers only
    // move the state the active tab owns.
    const handleAnimationToggle = () => {
        setAnimation(!animation);
    };

    const handleDimToggle = (checked: boolean) => {
        setDimmed(checked);
    };

    const handlePinToggle = () => {
        setPinned(!pinned);
    };

    const handleLayoutChange = (value: string) => {
        const mode = value as LayoutMode;
        setContextLayout(mode);

        // Apply direction options before setLayout so the layout engine uses them
        const dir = mode === 'force' ? '' : (directionsRef.current[mode] || getDefaultDirection(mode));
        if (mode === 'tree') {
            canvasRef.current?.setLayoutOptions({ tree: { direction: dir as HierarchyDirection } });
        } else if (mode === 'radial') {
            canvasRef.current?.setLayoutOptions({ radial: { direction: dir as RadialDirection } });
        }

        canvasRef.current?.setLayout(mode);

        // Non-force layouts auto-pin
        setPinned(mode !== 'force');

        setContextDirection(dir);
    };

    const handleDirectionChange = (value: string, targetLayout?: string) => {
        const effectiveLayout = targetLayout || layout;
        directionsRef.current = { ...directionsRef.current, [effectiveLayout]: value };
        setContextDirection(value);

        if (effectiveLayout === 'tree') {
            canvasRef.current?.setLayoutOptions({
                tree: { direction: value as HierarchyDirection }
            });
        } else if (effectiveLayout === 'radial') {
            canvasRef.current?.setLayoutOptions({
                radial: { direction: value as RadialDirection }
            });
        }
    };

    const animationDisabled = pinned || layout !== 'force';

    return (
        <div className="flex items-center gap-3 mobile:flex-wrap">
            {
                graph.getElements().length > 0 &&
                <>
                    {/* Divides the controls from the tabs beside them; in the mobile
                        sheet there is nothing to its left. */}
                    <div className="h-4 w-px bg-border rounded-full mobile:hidden" />
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <div data-testid="animationContainer" className="flex items-center gap-2">
                                {animation ? <Pause size={18} /> : <Play size={18} />}
                                <Switch
                                    data-testid="animationControl"
                                    aria-label={animation ? "Pause animation" : "Resume animation"}
                                    className="pointer-events-auto data-[state=unchecked]:bg-border"
                                    checked={animation}
                                    disabled={animationDisabled}
                                    onCheckedChange={handleAnimationToggle}
                                />
                            </div>
                        </TooltipTrigger>
                        <TooltipContent>
                            <p>{animation ? "Pause animation" : "Resume animation"}</p>
                        </TooltipContent>
                    </Tooltip>
                    <div className="h-4 w-px bg-border rounded-full" />
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <div data-testid="dimContainer" className="flex items-center gap-2">
                                <Telescope size={18} />
                                <Switch
                                    data-testid="dimControl"
                                    aria-label={dimmed ? "Disable focus mode" : "Enable focus mode"}
                                    className="pointer-events-auto data-[state=unchecked]:bg-border"
                                    checked={dimmed}
                                    onCheckedChange={handleDimToggle}
                                />
                            </div>
                        </TooltipTrigger>
                        <TooltipContent>
                            <p>{dimmed ? "Disable focus mode" : "Enable focus mode"}</p>
                        </TooltipContent>
                    </Tooltip>
                    <div className="h-4 w-px bg-border rounded-full" />
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <Button
                                data-testid="pinControl"
                                className={CONTROL_CLASS}
                                disabled={disabled}
                                indicator={indicator}
                                aria-label={pinned ? "Unpin nodes" : "Pin nodes on drag"}
                                aria-pressed={pinned}
                                title={pinned ? "Unpin nodes" : "Pin nodes on drag"}
                                onClick={handlePinToggle}
                            >
                                {pinned ? <Pin size={18} /> : <PinOff size={18} />}
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>
                            <p>{pinned ? "Unpin nodes" : "Pin nodes on drag"}</p>
                        </TooltipContent>
                    </Tooltip>
                </>
            }
            <div className="h-4 w-px bg-border rounded-full" />
            {/* A single choice, so a radio group: one tab stop, arrows move between options. */}
            <div
                data-testid="dimensionControl"
                role="radiogroup"
                aria-label="Graph dimension"
                className="flex items-center gap-0.5 rounded-md border border-border p-0.5 pointer-events-auto"
                onKeyDown={(e) => {
                    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
                    if (!step || disabled) return;
                    e.preventDefault();
                    const index = DIMENSIONS.findIndex(d => d.value === dimension);
                    const next = DIMENSIONS[(index + step + DIMENSIONS.length) % DIMENSIONS.length];
                    setDimension(next.value);
                    e.currentTarget.querySelector<HTMLButtonElement>(`[data-value="${next.value}"]`)?.focus();
                }}
            >
                {DIMENSIONS.map(d => (
                    <button
                        key={d.value}
                        type="button"
                        role="radio"
                        data-testid={`dimensionControl-${d.value}`}
                        data-value={d.value}
                        aria-checked={dimension === d.value}
                        tabIndex={dimension === d.value ? 0 : -1}
                        title={d.title}
                        className={cn(
                            "rounded px-1.5 py-0.5 text-xs font-medium disabled:opacity-50 mobile:min-h-10 mobile:min-w-10",
                            dimension === d.value ? "bg-secondary text-primary" : "text-muted-foreground hover:bg-secondary",
                        )}
                        disabled={disabled}
                        onClick={() => setDimension(d.value)}
                    >
                        {d.label}
                    </button>
                ))}
            </div>
            <div className="h-4 w-px bg-border rounded-full" />
            {/* Layout dropdown: click layout to select, sub-menu shows directions */}
            <DropdownMenu>
                <Tooltip>
                    <TooltipTrigger asChild>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button"
                                data-testid="layoutControl"
                                aria-label="Select graph layout"
                                className="flex items-center gap-1 text-sm pointer-events-auto rounded-md px-2 py-1 hover:bg-secondary disabled:opacity-50 mobile:min-h-11"
                                disabled={disabled}
                            >
                                {LAYOUTS.find(l => l.value === layout)?.label}
                                <ChevronDown size={14} />
                            </button>
                        </DropdownMenuTrigger>
                    </TooltipTrigger>
                    <TooltipContent>
                        <p>Layout</p>
                    </TooltipContent>
                </Tooltip>
                {/* Radix copies this z-index onto its popper wrapper, whose transform makes
                    it the only value that counts. On mobile it opens inside the tools sheet. */}
                <DropdownMenuContent className="mobile:z-50" align="center" data-testid="layoutDropdownContent" preventOutsideClose={tutorialOpen}>
                    <DropdownMenuRadioGroup value={layout} onValueChange={handleLayoutChange}>
                        <DropdownMenuRadioItem value="force">Force</DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger data-testid="layoutTreeSub" aria-label="Tree layout" aria-current={layout === 'tree'} className="pl-8 relative">
                            {
                                layout === 'tree' && (
                                    <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
                                        <Circle className="h-2 w-2 fill-current" />
                                    </span>
                                )
                            }
                            Tree
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent preventOutsideClose={tutorialOpen}>
                            {HIERARCHY_DIRECTIONS.map(d => (
                                <DropdownMenuItem
                                    key={d.value}
                                    data-testid={`layoutTreeDirection-${d.value}`}
                                    aria-label={`Tree direction ${d.label}`}
                                    aria-current={layout === 'tree' && direction === d.value}
                                    className={cn("pl-8 relative", layout === 'tree' && direction === d.value ? 'bg-accent' : '')}
                                    onSelect={() => {
                                        if (layout !== 'tree') handleLayoutChange('tree');
                                        handleDirectionChange(d.value, 'tree');
                                    }}
                                >
                                    {
                                        direction === d.value && (
                                            <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
                                                <Circle className="h-2 w-2 fill-current" />
                                            </span>
                                        )
                                    }
                                    {d.label}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger data-testid="layoutRadialSub" aria-label="Radial layout" aria-current={layout === 'radial'} className="pl-8 relative">
                            {layout === 'radial' && (
                                <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
                                    <Circle className="h-2 w-2 fill-current" />
                                </span>
                            )}
                            Radial
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent preventOutsideClose={tutorialOpen}>
                            {RADIAL_DIRECTIONS.map(d => (
                                <DropdownMenuItem
                                    key={d.value}
                                    data-testid={`layoutRadialDirection-${d.value}`}
                                    aria-label={`Radial direction ${d.label}`}
                                    aria-current={layout === 'radial' && direction === d.value}
                                    className={cn("pl-8 relative", layout === 'radial' && direction === d.value ? 'bg-accent' : '')}
                                    onSelect={() => {
                                        if (layout !== 'radial') handleLayoutChange('radial');
                                        handleDirectionChange(d.value, 'radial');
                                    }}
                                >
                                    {
                                        layout === 'radial' && direction === d.value && (
                                            <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
                                                <Circle className="h-2 w-2 fill-current" />
                                            </span>
                                        )
                                    }
                                    {d.label}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>
                </DropdownMenuContent>
            </DropdownMenu>
            {
                showZoom &&
                <>
                    <div className="h-4 w-px bg-border rounded-full" />
                    <ZoomControls
                        canvasRef={canvasRef}
                        disabled={disabled}
                        selectedElements={selectedElements}
                    />
                </>
            }
        </div>
    );
}