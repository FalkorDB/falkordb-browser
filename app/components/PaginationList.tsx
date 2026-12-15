import { cn, Query } from "@/lib/utils";
import { getExecutionTime } from "@/lib/queryStats";
import { getCypherErrorHint } from "@/lib/cypherErrors";
import { suggestForError } from "@/lib/cypherSuggestions";
import { Fragment, KeyboardEvent, MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { Check, Circle, Loader2, Star, X } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import useIsMobile from "@/lib/useIsMobile";
import useLongPress from "@/lib/useLongPress";
import { getFocusHoverIndex, getSearchKeyHoverIndex } from "@/lib/paginationListKeyboard";
import Button from "./ui/Button";
import Input from "./ui/Input";

type Item = string | Query;

/** How many more rows a phone reveals each time the list is scrolled near its end. */
const SCROLL_CHUNK = 30;

type ElementItem = {
    content: React.ReactNode;
    tooltip: string;
    className?: string;
    tooltipClassName?: string;
};

const getLastRun = (timestamp: number) => {
    const date = new Date(timestamp);
    const now = new Date();
    const timeDiff = now.getTime() - date.getTime();
    const hoursAgo = timeDiff / (1000 * 60 * 60);

    if (hoursAgo <= 24) {
        return date.toLocaleTimeString([], { hour12: false });
    }

    return date.toLocaleString([], { hour12: false });
};

const getItemClassName = (selected: boolean, hover: boolean, prefix: "text" | "bg" = "text") => {
    if (selected) return `${prefix}-primary border-primary`;
    if (hover) return `${prefix}-foreground border-foreground`;
    return `${prefix}-foreground/50 border-foreground/50`;
};

const getSeparator = () => (
    // Meaningless once the chips wrap onto two lines, and its 2/3 height stretches them.
    <div
        className={cn("h-2/3 w-px shrink-0 rounded-full bg-foreground/60 mobile:hidden")}
    />
);

const getStatusIcon = (status: Query["status"]) => {
    const size = 14;
    switch (status) {
        case "Empty":
            return <Circle color="orange" size={size} />;
        case "Failed":
            return <X size={size} color="red" />;
        default:
            return <Check size={size} color="green" />;
    }
};

const getQueryElement = (item: Query) => {
    const executionTime = getExecutionTime(item);

    // Build array of items to display
    const elements: ElementItem[] = [];

    if (item.status) {
        const errorHint = item.status === "Failed" && item.errorMessage
            ? (suggestForError(item.errorMessage, { query: item.text }) ?? getCypherErrorHint(item.errorMessage, { query: item.text })?.hint)
            : undefined;
        const statusTooltip = item.status === "Failed" && item.errorMessage
            ? `Error: ${item.errorMessage}${errorHint ? `\n💡 ${errorHint}` : ""}`
            : `Status: ${item.status}`;
        elements.push({
            content: getStatusIcon(item.status),
            tooltip: statusTooltip,
            className: "shrink-0",
            tooltipClassName: item.status === "Failed" ? "bg-destructive text-destructive-foreground whitespace-pre-line" : undefined
        });
    }

    if (item.elementsCount) {
        elements.push({
            content: `ELM: ${item.elementsCount}`,
            tooltip: `Elements: ${item.elementsCount}`,
        });
    }

    if (item.timestamp) {
        elements.push({
            content: `LR: ${getLastRun(item.timestamp)}`,
            tooltip: `Last Run: ${getLastRun(item.timestamp)}`,
            className: "truncate"
        });
    }

    if (item.graphName) {
        elements.push({
            content: `GN: ${item.graphName}`,
            tooltip: `Graph Name: ${item.graphName}`,
            className: "truncate"
        });
    }

    if (executionTime) {
        elements.push({
            content: `IET: ${executionTime}`,
            tooltip: `Internal Execution Time: ${executionTime}`,
            className: "truncate"
        });
    }

    return (
        // On a phone all four chips truncate to "EL…"/"LR: 14…" and the tooltips that
        // would explain them need a hover, so wrap onto a second line instead.
        <div className="min-w-0 flex gap-2 items-center text-foreground/60 overflow-hidden whitespace-nowrap mobile:flex-wrap mobile:gap-x-2 mobile:gap-y-0.5">
            {elements.map((element, index) => (
                <Fragment key={element.tooltip}>
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <div className={cn("truncate mobile:overflow-visible mobile:text-clip mobile:whitespace-normal mobile:break-words", element.className)}>{element.content}</div>
                        </TooltipTrigger>
                        <TooltipContent className={element.tooltipClassName}>
                            {element.tooltip}
                        </TooltipContent>
                    </Tooltip>
                    {index < elements.length - 1 && getSeparator()}
                </Fragment>
            ))}
        </div>
    );
};

interface Props<T extends Item> {
    list: T[]
    /** Receives the clicked ITEM, not its label: labels are not unique (query history repeats text). */
    onClick: (item: T, evt: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLInputElement>) => void
    dataTestId: string
    label: string
    afterSearchCallback: (newFilteredList: T[]) => void
    isSelected: (item: T) => boolean
    onDoubleClick?: (item: T, evt: MouseEvent<HTMLButtonElement>) => void
    /** Press and hold on a row, the phone's way into a multi-selection. */
    onLongPress?: (item: T) => void
    onToggleFav?: (item: T, name?: string) => void
    searchRef: React.RefObject<HTMLInputElement | null>
    isLoading?: boolean
    className?: string
    actionButtons?: React.ReactNode
    itemIndicator?: (item: T) => React.ReactNode
    children?: React.ReactNode
}

export default function PaginationList<T extends Item>({ list, onClick, onDoubleClick, onLongPress, dataTestId, afterSearchCallback, isSelected, onToggleFav, label, isLoading, className, children, searchRef, actionButtons, itemIndicator }: Props<T>) {

    const [filteredList, setFilteredList] = useState<T[]>([...list]);
    const [hoverIndex, setHoverIndex] = useState<number>(0);
    const [stepCounter, setStepCounter] = useState(0);
    const [pageCount, setPageCount] = useState(0);
    const [search, setSearch] = useState("");
    const [itemsPerPage, setItemsPerPage] = useState(1);
    const [favDialogItem, setFavDialogItem] = useState<T | null>(null);
    const [favName, setFavName] = useState("");
    const [visibleCount, setVisibleCount] = useState(SCROLL_CHUNK);

    const isMobile = useIsMobile();

    const containerRef = useRef<HTMLUListElement>(null);
    // Only one row can be held at a time, so the gesture is shared and the row it
    // started on is remembered on the way down.
    const pressedItem = useRef<T | undefined>(undefined);
    // Whether the latest input was Shift+Tab, so focus returning to the search from a
    // later control lands on the last row instead of the first.
    const backwardTabRef = useRef(false);

    useEffect(() => {
        const trackKey = (e: globalThis.KeyboardEvent) => { backwardTabRef.current = e.key === "Tab" && e.shiftKey; };
        const resetOnPointer = () => { backwardTabRef.current = false; };
        document.addEventListener("keydown", trackKey, true);
        document.addEventListener("pointerdown", resetOnPointer, true);
        return () => {
            document.removeEventListener("keydown", trackKey, true);
            document.removeEventListener("pointerdown", resetOnPointer, true);
        };
    }, []);

    const handleLongPress = useCallback(() => {
        if (!onLongPress || !pressedItem.current) return false;
        onLongPress(pressedItem.current);
        return true;
    }, [onLongPress]);

    const { handlers: longPressHandlers, consumeClick } = useLongPress(onLongPress ? handleLongPress : undefined);

    const startIndex = stepCounter * itemsPerPage;
    const endIndex = Math.min(startIndex + itemsPerPage, filteredList.length);
    // A phone scrolls one continuous list instead of paging; rows there size to their content.
    const items = isMobile ? filteredList.slice(0, visibleCount) : filteredList.slice(startIndex, endIndex);
    const itemHeight = typeof items[0] === "string" ? 30 : 40;

    useEffect(() => {
        setVisibleCount(SCROLL_CHUNK);
    }, [search, isMobile]);

    useEffect(() => {
        setStepCounter(0);
        setHoverIndex(0);
    }, [search]);

    useEffect(() => {
        const newPageCount = Math.ceil(filteredList.length / itemsPerPage);
        setPageCount(newPageCount);
        if (newPageCount < stepCounter + 1) setStepCounter(Math.max(0, newPageCount - 1));
    }, [filteredList, itemsPerPage, stepCounter]);

    useEffect(() => {
        const calculateItemsPerPage = () => {
            if (containerRef.current) {
                const containerHeight = containerRef.current.clientHeight;
                const calculatedItems = Math.floor(containerHeight / itemHeight);
                setItemsPerPage(Math.max(1, calculatedItems));
            }
        };

        calculateItemsPerPage();

        const resizeObserver = new ResizeObserver(() => {
            calculateItemsPerPage();
        });

        if (containerRef.current) {
            resizeObserver.observe(containerRef.current);
        }

        return () => {
            resizeObserver.disconnect();
        };
    }, [itemHeight, items, items.length]);

    useEffect(() => {
        const applyFilter = () => {
            const newFilteredList = list.filter((item) => !search || (typeof item === "string" ? item.toLowerCase().includes(search.toLowerCase()) : item.text.toLowerCase().includes(search.toLowerCase()))) || [];
            if (JSON.stringify(newFilteredList) !== JSON.stringify(filteredList)) {
                setFilteredList([...newFilteredList]);
                afterSearchCallback([...newFilteredList]);
            }
        };

        if (!search) {
            applyFilter();
            return undefined;
        }

        const timeout = setTimeout(applyFilter, 500);

        return () => {
            clearTimeout(timeout);
        };
    }, [afterSearchCallback, list, search, filteredList]);

    const handleSetStepCounter = (callback: ((prev: number) => number) | number) => {
        setStepCounter(callback);
        searchRef.current?.focus();
    };

    return (
        <div className={cn("w-full flex flex-col gap-2 p-2", className)}>
            {children}
            {/* Wraps so the search keeps a usable width: once the action buttons leave it
               less than `basis-56`, it drops onto a row of its own instead of shrinking. */}
            <div className="flex flex-wrap gap-2 items-center min-w-0">
                {actionButtons}
                <Input
                    ref={searchRef as React.RefObject<HTMLInputElement>}
                    data-testid={`${label}Search`}
                    className="grow basis-56 min-w-0 bg-background text-foreground text-xs"
                    value={search}
                    placeholder={`Search for a ${label}`}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Escape") {
                            e.preventDefault();
                            setSearch("");
                        }

                        const nextHoverIndex = getSearchKeyHoverIndex(e.key, e.shiftKey, hoverIndex, items.length);
                        if (nextHoverIndex !== undefined) {
                            e.preventDefault();
                            // A looping focus scope around the list (e.g. the graph selector's
                            // popover) would otherwise still move focus on this Tab.
                            if (e.key === "Tab") e.stopPropagation();
                            setHoverIndex(nextHoverIndex);
                        }

                        if (e.key === "Enter") {
                            e.preventDefault();
                            // No row is highlighted (empty list, or one that shrank under the highlight).
                            const item = items[hoverIndex];
                            if (item !== undefined) onClick(item, e);
                        }
                    }}
                    onFocus={() => setHoverIndex(getFocusHoverIndex(backwardTabRef.current, items.length))}
                    onBlur={() => {
                        // A later refocus that no Shift+Tab caused (e.g. returning to the window)
                        // must not land on the last row.
                        backwardTabRef.current = false;
                        setHoverIndex(-1);
                    }}
                />
                {isLoading && <Loader2 data-testid={`${label}SearchLoading`} className="w-4 h-4 animate-spin duration-[infinite]" />}
            </div>
            <ul
                ref={containerRef}
                data-testid="queryList"
                onScroll={(e) => {
                    if (!isMobile) return;
                    const el = e.currentTarget;
                    if (el.scrollHeight - el.scrollTop - el.clientHeight > itemHeight * 2) return;
                    setVisibleCount(prev => Math.min(prev + SCROLL_CHUNK, filteredList.length));
                }}
                className={cn("h-1 grow flex flex-col", isMobile && "overflow-y-auto", items.length > 0 && typeof items[0] === "object" && "SofiaSans")}
            >
                {
                    items.map((item, index) => {
                        const selected = isSelected ? isSelected(item) : false;
                        const hover = hoverIndex === index;
                        const isString = typeof item === "string";
                        const text = isString ? item : item.text;
                        const indicator = itemIndicator?.(item);
                        const queryText = (
                            <p data-testid={`${dataTestId}${text}Text`} className={cn("truncate w-full text-left", getItemClassName(selected, hover))}>{text}</p>
                        );

                        const isFav = !isString && item.fav;

                        const content = (
                            <>
                                {
                                    !isString && (item.status || item.elementsCount || item.timestamp || item.graphName || getExecutionTime(item)) &&
                                    <div className="w-full flex justify-between text-xs">
                                        {getQueryElement(item)}
                                        {!isString && onToggleFav && (
                                            <div
                                                className="shrink-0 min-w-0 max-w-[45%] flex items-center gap-1 justify-end overflow-hidden whitespace-nowrap"
                                            >
                                                {
                                                    item.name &&
                                                    <Tooltip>
                                                        <TooltipTrigger asChild>
                                                            <p className="text-fav font-medium truncate">{item.name}</p>
                                                        </TooltipTrigger>
                                                        <TooltipContent>
                                                            Favorite name: {item.name}
                                                        </TooltipContent>
                                                    </Tooltip>
                                                }
                                                <Button
                                                    className="shrink-0"
                                                    data-testid={`${dataTestId}${text}Fav`}
                                                    title={isFav ? "Remove from favorites" : "Add to favorites"}
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        if (isFav) {
                                                            onToggleFav(item);
                                                        } else {
                                                            setFavDialogItem(item);
                                                            setFavName("");
                                                        }
                                                    }}
                                                    onContextMenu={(e) => {
                                                        e.preventDefault();
                                                        e.stopPropagation();
                                                    }}
                                                >
                                                    <Star size={14} className={cn(isFav ? "fill-fav text-fav" : "text-foreground/40")} />
                                                </Button>
                                            </div>
                                        )}
                                    </div>
                                }
                                {
                                    onClick ?
                                        <Button
                                            className={cn("w-full h-full gap-0", !isString ? "flex-col" : "text-center")}
                                            data-testid={`${dataTestId}${text}Button`}
                                            title={text}
                                            onMouseEnter={() => setHoverIndex(index)}
                                            onMouseLeave={() => searchRef.current !== document.activeElement && setHoverIndex(-1)}
                                            onClick={(e) => {
                                                if (consumeClick()) return;
                                                onClick(item, e);
                                            }}
                                            onDoubleClick={(e) => {
                                                if (onDoubleClick) {
                                                    onDoubleClick(item, e);
                                                }
                                            }}
                                            tabIndex={-1}
                                        >
                                            {queryText}
                                        </Button>
                                        : queryText
                                }
                            </>
                        );

                        return (
                            <li
                                className={cn(
                                    "border-b cursor-pointer relative",
                                    isMobile && "shrink-0 py-1",
                                    onLongPress && "select-none",
                                    getItemClassName(selected, hover)
                                )}
                                data-testid={`${dataTestId}${text}`}
                                data-long-press={onLongPress ? "" : undefined}
                                style={isMobile ? { minHeight: `${itemHeight}px` } : { height: `${itemHeight}px` }}
                                key={text}
                                {...longPressHandlers}
                                onPointerDown={(e) => {
                                    pressedItem.current = item;
                                    longPressHandlers.onPointerDown(e);
                                }}
                                onContextMenu={(e) => {
                                    // Android raises its own menu on a long press, which would
                                    // cancel the gesture's pointer sequence.
                                    if (onLongPress) e.preventDefault();
                                }}
                            >
                                {
                                    // The indicator sits beside the row button rather than inside
                                    // it, so its tooltip isn't nested in the button's tooltip.
                                    indicator ?
                                        <div className="flex items-center gap-2 w-full h-full min-w-0">
                                            {indicator}
                                            <div className="flex flex-col grow min-w-0 h-full">{content}</div>
                                        </div>
                                        : content
                                }
                            </li>
                        );
                    })
                }
            </ul >
            {!isMobile && <ul className="flex gap-6 p-0 items-center justify-center">
                <li className="flex gap-4">
                    <Button disabled={stepCounter < 4} label="<<" title="Previous 5 pages" onClick={() => setStepCounter(prev => prev > 4 ? prev - 5 : prev)} />
                    <Button disabled={stepCounter === 0} label="<" title="Previous page" onClick={() => handleSetStepCounter(prev => prev > 0 ? prev - 1 : prev)} />
                </li>
                {
                    Array(pageCount).fill(0).map((_, index) => index)
                        .slice(
                            Math.max(0, Math.min(
                                stepCounter - 1,
                                pageCount - 3
                            )),
                            Math.min(
                                Math.max(3, stepCounter + 2),
                                pageCount
                            )
                        )
                        .map((index) => (
                            <li key={index}>
                                <Button
                                    className={cn(index === stepCounter ? "text-foreground" : "text-gray-500")}
                                    label={`[${index + 1}]`}
                                    title={`Page ${index + 1}`}
                                    onClick={() => {
                                        handleSetStepCounter(index);
                                    }}
                                />
                            </li>
                        ))
                }
                <li className="flex gap-4">
                    <Button disabled={stepCounter > pageCount - 2} label=">" title="Next page" onClick={() => handleSetStepCounter(prev => prev < pageCount - 1 ? prev + 1 : prev)} />
                    <Button disabled={stepCounter > pageCount - 6} label=">>" title="Next 5 pages" onClick={() => handleSetStepCounter(prev => prev < pageCount - 5 ? prev + 5 : prev)} />
                </li>
            </ul>}
            <Dialog open={!!favDialogItem} onOpenChange={(open) => { if (!open) setFavDialogItem(null); }}>
                <DialogContent className="max-w-sm" onPointerDownOutside={(e) => e.preventDefault()}>
                    <DialogHeader>
                        <DialogTitle>Add to Favorites</DialogTitle>
                        <DialogDescription>Enter a nick name (optional)</DialogDescription>
                    </DialogHeader>
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(e) => {
                            e.preventDefault();

                            if (favDialogItem && onToggleFav) {
                                onToggleFav(favDialogItem, favName.trim());
                                setFavDialogItem(null);
                            }

                        }}
                    >
                        <Input
                            autoFocus
                            className="bg-background"
                            placeholder="Favorite name"
                            value={favName}
                            onChange={(e) => setFavName(e.target.value)}
                        />
                        <div className="flex justify-end gap-2">
                            <Button
                                variant="Secondary"
                                label="Cancel"
                                onClick={() => setFavDialogItem(null)}
                            />
                            <Button
                                variant="Primary"
                                label="Save"
                                type="submit"
                            />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </div >
    );
}

PaginationList.defaultProps = {
    className: undefined,
    children: undefined,
    isLoading: undefined,
    onToggleFav: undefined,
};